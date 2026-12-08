[CmdletBinding()]
param(
    [string]$Email = 'phone.volunteer@local.test',
    [string]$Password = 'RescueTest2026!',
    [string]$DisplayName = 'Phone Test Volunteer'
)

$script = @'
import os

from django.contrib.auth import get_user_model
from alerts.models import UserProfile

email = os.environ['LOCAL_TEST_EMAIL']
password = os.environ['LOCAL_TEST_PASSWORD']
display_name = os.environ['LOCAL_TEST_DISPLAY_NAME']

User = get_user_model()
user, created = User.objects.get_or_create(
    username=email,
    defaults={'email': email, 'is_active': True},
)
user.email = email
user.is_active = True
user.set_password(password)
user.save()

profile = user.userprofile
profile.display_name = display_name
profile.role = UserProfile.Role.USER
profile.is_available = False
profile.save()

print(f"{'Created' if created else 'Reset'} local volunteer account: {email}")
'@

$dockerArgs = @(
    'compose', '-f', 'docker-compose.local.yml',
    'exec', '-T',
    '-e', "LOCAL_TEST_EMAIL=$Email",
    '-e', "LOCAL_TEST_PASSWORD=$Password",
    '-e', "LOCAL_TEST_DISPLAY_NAME=$DisplayName",
    'backend', 'python', 'manage.py', 'shell', '-c', $script
)

& docker @dockerArgs
if ($LASTEXITCODE -ne 0) {
    throw 'Could not create the local test volunteer. Start the local development services first.'
}
