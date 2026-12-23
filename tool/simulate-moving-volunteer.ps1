[CmdletBinding()]
param(
    [string]$Email = 'map.moving@local.test',
    [string]$Password = 'MapMoving2026!',
    [string]$DisplayName = 'Map Moving Test Volunteer',
    [string]$AnchorEmail = 'phone.volunteer@local.test',
    [int]$Iterations = 0
)

$ErrorActionPreference = 'Stop'

$script = @'
import math
import os

from django.contrib.auth import get_user_model
from django.utils import timezone

from alerts.models import UserProfile

email = os.environ['SIMULATED_VOLUNTEER_EMAIL']
password = os.environ['SIMULATED_VOLUNTEER_PASSWORD']
display_name = os.environ['SIMULATED_VOLUNTEER_DISPLAY_NAME']
anchor_email = os.environ['SIMULATED_VOLUNTEER_ANCHOR_EMAIL']
tick = int(os.environ['SIMULATED_VOLUNTEER_TICK'])

User = get_user_model()
anchor = UserProfile.objects.select_related('user').get(user__username=anchor_email)
if anchor.latitude is None or anchor.longitude is None:
    raise RuntimeError(f'Anchor user has no location: {anchor_email}')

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
profile.is_available = True
profile.latitude = anchor.latitude + 0.0012 * math.sin(tick / 2)
profile.longitude = anchor.longitude + 0.0012 * math.cos(tick / 2)
profile.location_updated_at = timezone.now()
profile.save()

print(
    f"{'Created' if created else 'Updated'} {email}: "
    f"{profile.latitude:.6f}, {profile.longitude:.6f} at {profile.location_updated_at.isoformat()}"
)
'@

$count = 0
while ($Iterations -eq 0 -or $count -lt $Iterations) {
    $dockerArgs = @(
        'compose', '-f', 'docker-compose.local.yml',
        'exec', '-T',
        '-e', "SIMULATED_VOLUNTEER_EMAIL=$Email",
        '-e', "SIMULATED_VOLUNTEER_PASSWORD=$Password",
        '-e', "SIMULATED_VOLUNTEER_DISPLAY_NAME=$DisplayName",
        '-e', "SIMULATED_VOLUNTEER_ANCHOR_EMAIL=$AnchorEmail",
        '-e', "SIMULATED_VOLUNTEER_TICK=$count",
        'backend', 'python', 'manage.py', 'shell', '-c', $script
    )
    & docker @dockerArgs
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not update the simulated volunteer location. Start the local development services first.'
    }

    $count++
    if ($Iterations -eq 0 -or $count -lt $Iterations) {
        Start-Sleep -Seconds 60
    }
}
