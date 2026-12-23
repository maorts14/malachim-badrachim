from django.contrib import admin
from django.contrib import messages
from django.contrib.auth.admin import UserAdmin
from django.contrib.auth.models import User
from django.db import transaction
from django.shortcuts import redirect

from .models import Alert, AlertAssignment, UserProfile
from .voice_rooms import VoiceRoomUnavailable, retire_account_voice_rooms


admin.site.unregister(User)


@admin.register(User)
class VoiceSafeUserAdmin(UserAdmin):
    def _retire_accounts(self, user_ids):
        profiles = list(UserProfile.objects.filter(user_id__in=user_ids)
                        .order_by('user_id').select_for_update(of=('self',)))
        retire_account_voice_rooms(user_ids, profiles)

    def save_model(self, request, obj, form, change):
        if change:
            current = User.objects.select_for_update().get(pk=obj.pk)
            if current.is_active and not obj.is_active:
                self._retire_accounts([obj.pk])
        super().save_model(request, obj, form, change)

    def delete_model(self, request, obj):
        User.objects.select_for_update().get(pk=obj.pk)
        self._retire_accounts([obj.pk])
        super().delete_model(request, obj)

    def delete_queryset(self, request, queryset):
        user_ids = list(queryset.order_by('pk').select_for_update().values_list('pk', flat=True))
        self._retire_accounts(user_ids)
        queryset.delete()

    def _handle_voice_failure(self, request):
        self.message_user(request, str(VoiceRoomUnavailable.default_detail), level=messages.ERROR)
        return redirect(request.path)

    def changeform_view(self, request, object_id=None, form_url='', extra_context=None):
        try:
            return super().changeform_view(request, object_id, form_url, extra_context)
        except VoiceRoomUnavailable:
            return self._handle_voice_failure(request)

    def delete_view(self, request, object_id, extra_context=None):
        try:
            return super().delete_view(request, object_id, extra_context)
        except VoiceRoomUnavailable:
            return self._handle_voice_failure(request)

    def changelist_view(self, request, extra_context=None):
        try:
            with transaction.atomic():
                return super().changelist_view(request, extra_context)
        except VoiceRoomUnavailable:
            return self._handle_voice_failure(request)


@admin.register(Alert)
class AlertAdmin(admin.ModelAdmin):
    list_display = ("id", "title", "status", "priority", "created_at")
    list_filter = ("status", "priority", "created_at")
    search_fields = ("title", "description")
    ordering = ("-created_at",)


@admin.register(AlertAssignment)
class AlertAssignmentAdmin(admin.ModelAdmin):
    list_display = ('alert', 'user', 'status', 'dispatched_by', 'updated_at')
    list_filter = ('status',)
    search_fields = ('alert__title', 'user__username')
