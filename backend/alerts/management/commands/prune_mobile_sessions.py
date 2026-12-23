from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from alerts.models import MobileSession


class Command(BaseCommand):
    help = 'Delete mobile sessions whose refresh tokens have expired.'

    def handle(self, *args, **options):
        deleted = 0
        while True:
            with transaction.atomic():
                ids = list(MobileSession.objects.filter(expires_at__lt=timezone.now())
                           .order_by('pk').select_for_update(skip_locked=True)
                           .values_list('pk', flat=True)[:500])
                if not ids:
                    break
                MobileSession.objects.filter(pk__in=ids).delete()
                deleted += len(ids)
        self.stdout.write(f'Deleted {deleted} expired mobile sessions.')
