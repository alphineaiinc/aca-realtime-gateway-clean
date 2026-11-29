BEGIN;
ALTER TABLE public.aca_request_outbox
 ADD COLUMN notification_state text NOT NULL DEFAULT 'pending' CHECK(notification_state IN ('pending','reserved','uncertain','accepted')),
 ADD COLUMN notification_attempt text UNIQUE,
 ADD COLUMN notification_reserved_at timestamptz,
 ADD COLUMN notification_receipt text,
 ADD CONSTRAINT aca_request_notification_shape CHECK (
 (notification_state='pending' AND notification_attempt IS NULL AND notification_reserved_at IS NULL AND notification_receipt IS NULL)
 OR (notification_state IN ('reserved','uncertain') AND notification_attempt IS NOT NULL AND notification_reserved_at IS NOT NULL AND notification_receipt IS NULL AND delivered_at IS NULL)
 OR (notification_state='accepted' AND notification_attempt IS NOT NULL AND notification_reserved_at IS NOT NULL AND notification_receipt IS NOT NULL AND delivered_at IS NOT NULL));
REVOKE ALL ON public.aca_request_outbox FROM PUBLIC;
COMMIT;
