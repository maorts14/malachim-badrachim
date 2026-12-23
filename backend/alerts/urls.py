from django.urls import path
from rest_framework.routers import DefaultRouter
from .mobile_token_views import MobileTokenObtainPairView, MobileTokenRefreshView

from .views import (
    AlertViewSet, RegisterDeviceView, WhoAmIView, RegisterView,
    SessionView, SessionLoginView, SessionLogoutView, JWTLogoutView, DeferredSessionLogoutView,
    PasswordResetRequestView, PasswordResetConfirmView,
    UserProfileViewSet, GroupViewSet, MessageViewSet, NotificationViewSet,
)

router = DefaultRouter()
router.register(r"alerts", AlertViewSet, basename="alert")
router.register(r"user", UserProfileViewSet, basename="user")
router.register(r"group", GroupViewSet, basename="group")
router.register(r"message", MessageViewSet, basename="message")
router.register(r"notification", NotificationViewSet, basename="notification")

urlpatterns = router.urls + [
    path('token/', MobileTokenObtainPairView.as_view(), name='token_obtain_pair'),
    path('token/refresh/', MobileTokenRefreshView.as_view(), name='token_refresh'),
    path('auth/register/', RegisterView.as_view(), name='register'),
    path('auth/logout/', JWTLogoutView.as_view(), name='jwt-logout'),
    path('auth/revoke-session/', DeferredSessionLogoutView.as_view(), name='deferred-session-logout'),
    path('auth/password-reset/', PasswordResetRequestView.as_view(), name='password-reset'),
    path('auth/password-reset/<uid>/<token>/', PasswordResetConfirmView.as_view(), name='password-reset-confirm'),
    # Both spellings are registered on purpose. Shipped mobile builds POST to
    # the slashless form; dropping it would make APPEND_SLASH answer with a 301
    # that most HTTP clients replay as a GET, silently losing the device token.
    # The cost is a drf-spectacular W001 operationId collision, which is
    # cosmetic and resolved with a numeral suffix.
    path('notifications/token', RegisterDeviceView.as_view(), name='register-device'),
    path('notifications/token/', RegisterDeviceView.as_view(), name='register-device-slash'),
    path('auth/whoami/', WhoAmIView.as_view(), name='whoami'),
    path('auth/session/', SessionView.as_view(), name='session'),
    path('auth/session/login/', SessionLoginView.as_view(), name='session-login'),
    path('auth/session/logout/', SessionLogoutView.as_view(), name='session-logout'),
]
