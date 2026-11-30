// n8n Code node "Flatten Items" (mode: Run Once for All Items).
// Turns each extracted order into one row per order line for Google Sheets:
// normalises sizes, attaches clarification questions to their lines,
// sets a status from the request type and builds an upsert key.

// Cyrillic look-alike letters that customers (and sometimes the model) use in sizes.
const CYRILLIC_EM = /[\u041C\u043C]/g; // capital and small Em, looks like M
const CYRILLIC_HA = /[\u0425\u0445]/g; // capital and small Ha, looks like x

function normalizeSize(size) {
  if (!size) return null;
  return String(size)
    .trim()
    .replace(CYRILLIC_EM, 'M')
    .replace(CYRILLIC_HA, 'x')
    .replace(/\*/g, 'x')
    .replace(/(\d),(\d)/g, '$1.$2') // decimal comma -> dot
    .replace(/\s+/g, '')
    .replace(/^m/, 'M');
}

function statusFor(requestType, hasQuestions) {
  switch (requestType) {
    case 'price_request':
      return 'quote_needed';
    case 'question':
    case 'not_order':
      return 'manual_review';
    default:
      return hasQuestions ? 'clarifying' : 'new';
  }
}

const out = [];

$input.all().forEach((input, inputIndex) => {
  const o = input.json;
  const order = o.order;
  const items = order.items || [];
  const clarifications = order.clarifications || [];

  // Questions about the whole order (item_index = null) go on the first row only.
  const orderQuestions = clarifications
    .filter((c) => c.item_index === null)
    .map((c) => c.question);

  const common = {
    message_id: o.message_id,
    order_date: o.order_date,
    from: o.from,
    subject: o.subject,
    customer: order.customer,
    delivery_date: order.delivery_date,
    request_type: order.request_type,
    status: statusFor(order.request_type, clarifications.length > 0),
    notes: order.notes,
  };

  // No recognisable order lines: keep one placeholder row so the message is never lost.
  if (items.length === 0) {
    const expectsItems = order.request_type === 'order' || order.request_type === 'price_request';
    const questions = orderQuestions.length
      ? orderQuestions
      : expectsItems
        ? ['No order lines recognised']
        : [];

    out.push({
      json: {
        ...common,
        row_key: `${o.message_id}-0`,
        item_no: 0,
        name: null,
        size: null,
        standard: null,
        coating: null,
        qty: null,
        unit: null,
        needs_clarification: questions.length > 0,
        clarification: questions.length ? questions.join('; ') : null,
      },
      pairedItem: { item: inputIndex },
    });
    return; // next message
  }

  items.forEach((it, i) => {
    const itemQuestions = clarifications
      .filter((c) => c.item_index === i)
      .map((c) => c.question);
    const questions = i === 0 ? [...itemQuestions, ...orderQuestions] : itemQuestions;

    out.push({
      json: {
        ...common,
        row_key: `${o.message_id}-${i + 1}`,
        item_no: i + 1,
        name: it.name,
        size: normalizeSize(it.size),
        standard: it.standard,
        coating: it.coating,
        qty: it.qty,
        unit: it.unit,
        needs_clarification: questions.length > 0,
        clarification: questions.length ? questions.join('; ') : null,
      },
      pairedItem: { item: inputIndex },
    });
  });
});

return out;
