import logging
import os

import firebase_admin
from firebase_admin import credentials, messaging

from .models import Alert, AlertAssignment, DeviceRegistration

logger = logging.getLogger(__name__)
FCM_MULTICAST_LIMIT = 500


def send_alert_assignment_notification(*, alert, user_ids):
    """Best-effort FCM delivery; assignment persistence never depends on FCM."""
    pending_user_ids = AlertAssignment.objects.filter(
        alert_id=alert.pk,
        alert__status__in=[Alert.Status.OPEN, Alert.Status.DISPATCHED, Alert.Status.ACCEPTED, Alert.Status.IN_PROGRESS],
        user_id__in=user_ids,
        status=AlertAssignment.Status.PENDING,
    ).values_list('user_id', flat=True)
    tokens = list(
        DeviceRegistration.objects.filter(user_uid__in=[str(user_id) for user_id in pending_user_ids])
        .values_list('push_token', flat=True)
    )
    return _send_alert_notification(
        alert_id=alert.id, tokens=tokens, event_type='alert_assignment',
        body='פתחו את האפליקציה לצפייה בפרטים.',
    )


def send_alert_closed_notification(*, alert_id, status):
    """Notify currently assigned volunteers after a committed closure."""
    user_ids = AlertAssignment.objects.filter(
        alert_id=alert_id,
        alert__status=status,
        status__in=[AlertAssignment.Status.PENDING, AlertAssignment.Status.ACCEPTED, AlertAssignment.Status.ARRIVED],
    ).values_list('user_id', flat=True)
    tokens = list(
        DeviceRegistration.objects.filter(user_uid__in=[str(user_id) for user_id in user_ids])
        .values_list('push_token', flat=True)
    )
    body = ('אירוע שהוקציתם אליו בוטל. פתחו את האפליקציה לפרטים.'
            if status == Alert.Status.CANCELLED else
            'אירוע שהוקציתם אליו הסתיים. פתחו את האפליקציה לפרטים.')
    return _send_alert_notification(alert_id=alert_id, tokens=tokens, event_type='alert_closed', body=body)


def send_event_chat_message_notification(*, message):
    """Notify responders already travelling to or present at an incident."""
    if message.alert_id is None:
        return 0
    user_ids = AlertAssignment.objects.filter(
        alert_id=message.alert_id,
        status__in=[AlertAssignment.Status.ACCEPTED, AlertAssignment.Status.ARRIVED],
    ).exclude(user_id=message.sender_id).values_list('user_id', flat=True)
    tokens = list(
        DeviceRegistration.objects.filter(user_uid__in=[str(user_id) for user_id in user_ids])
        .values_list('push_token', flat=True)
    )
    return _send_alert_notification(
        alert_id=message.alert_id,
        tokens=tokens,
        event_type='event_chat_message',
        body='נשלחה הודעה חדשה בשיח האירוע. פתחו את האפליקציה לפרטים.',
    )


def _send_alert_notification(*, alert_id, tokens, event_type, body):
    if not tokens:
        return 0

    try:
        try:
            firebase_admin.get_app()
        except ValueError:
            service_account = os.environ.get('FIREBASE_SERVICE_ACCOUNT')
            try:
                firebase_admin.initialize_app(
                    credentials.Certificate(service_account) if service_account else None,
                )
            except ValueError:
                # Another request may have initialized the default app meanwhile.
                firebase_admin.get_app()
    except Exception:
        logger.exception('Unable to initialize alert notifications', extra={'alert_id': alert_id})
        return 0

    success_count = 0
    for start in range(0, len(tokens), FCM_MULTICAST_LIMIT):
        batch = tokens[start:start + FCM_MULTICAST_LIMIT]
        message = messaging.MulticastMessage(
            tokens=batch,
            notification=messaging.Notification(
                title='עדכון אירוע',
                body=body,
            ),
            data={
                'type': event_type,
                'alert_id': str(alert_id),
                'deepLink': 'rescue://events/{}'.format(alert_id),
            },
        )
        try:
            response = messaging.send_each_for_multicast(message)
            success_count += response.success_count
            if response.failure_count:
                logger.warning('Some alert notifications failed', extra={
                    'alert_id': alert_id, 'failure_count': response.failure_count,
                })
        except Exception:
            logger.exception('Unable to deliver alert notification batch', extra={'alert_id': alert_id})
    return success_count
