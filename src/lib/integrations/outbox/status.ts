import type { IntegrationOutboxEvent } from '@/lib/webhooks/events';

/**
 * Map a stored WhatsApp message status onto a versioned outbox event.
 * Unknown statuses stay on the legacy `message.status_updated` webhook.
 */
export function messageStatusEvent(
  status: string
): IntegrationOutboxEvent | null {
  switch (status) {
    case 'queued':
    case 'pending':
      return 'message.queued';
    case 'accepted':
    case 'sent':
      return 'message.sent';
    case 'delivered':
      return 'message.delivered';
    case 'read':
      return 'message.read';
    case 'failed':
      return 'message.failed';
    default:
      return null;
  }
}
