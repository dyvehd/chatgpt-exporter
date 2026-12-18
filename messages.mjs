// Catalog dates are ISO 8601; individual messages and the conversation endpoint
// use Unix seconds. Keep provider time separate from local millisecond clocks.
export function seconds(value) {
  if (Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.includes('T')) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

export const visible = message => message && ['user','assistant'].includes(message.author?.role) &&
  !message.metadata?.is_visually_hidden_from_conversation && ['text','multimodal_text'].includes(message.content?.content_type);
