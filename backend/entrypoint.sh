#!/bin/sh
set -e

until python -c "
import django, os
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'config.settings')
django.setup()
from django.db import connection
connection.ensure_connection()
" 2>/dev/null; do
  echo "Waiting for database..."
  sleep 2
done

echo "Database ready."

python manage.py migrate --noinput

# Daphne does not serve static files the way runserver did; WhiteNoise serves
# them from STATIC_ROOT, which this populates (needed for the Django admin CSS).
python manage.py collectstatic --noinput

# The application exposes authenticated WebSockets under /ws/.  Daphne serves
# both HTTP and ASGI WebSockets; gunicorn's WSGI worker cannot do that.
exec daphne -b 0.0.0.0 -p 8000 config.asgi:application
