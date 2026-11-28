const out = [];

$input.all().forEach((input, inputIndex) => {
  const o = input.json;
  const clarifications = o.order.clarifications || [];

  // вопросы ко всему заказу (item_index = null)
  const orderQuestions = clarifications
    .filter((c) => c.item_index === null)
    .map((c) => c.question);

  // заказ без распознанных позиций — одна служебная строка, чтобы он не потерялся
  if (o.order.items.length === 0) {
    out.push({
      json: {
        message_id: o.message_id,
        row_key: `${o.message_id}-0`,
        item_no: 0,
        order_date: o.order_date,
        from: o.from,
        subject: o.subject,
        customer: o.order.customer,
        name: null,
        size: null,
        standard: null,
        coating: null,
        qty: null,
        unit: null,
        delivery_date: o.order.delivery_date,
        needs_clarification: true,
        clarification: orderQuestions.length
          ? orderQuestions.join("; ")
          : "Не удалось распознать позиции заказа",
        status: "clarifying",
        notes: o.order.notes,
        request_type: o.request_type,
      },
      pairedItem: { item: inputIndex },
    });
    return; // к следующему письму
  }

  o.order.items.forEach((it, i) => {
    const itemQuestions = clarifications
      .filter((c) => c.item_index === i)
      .map((c) => c.question);
    const questions = [...itemQuestions, ...orderQuestions];

    out.push({
      json: {
        message_id: o.message_id,
        row_key: `${o.message_id}-${i + 1}`,
        item_no: i + 1,
        order_date: o.order_date,
        from: o.from,
        subject: o.subject,
        customer: o.order.customer,
        name: it.name,
        size: it.size,
        standard: it.standard,
        coating: it.coating,
        qty: it.qty,
        unit: it.unit,
        delivery_date: o.order.delivery_date,
        needs_clarification: questions.length > 0,
        clarification: questions.length ? questions.join("; ") : null,
        status: o.needs_clarification ? "clarifying" : "new",
        notes: o.order.notes,
        request_type: o.request_type,
      },
      pairedItem: { item: inputIndex },
    });
  });
});

return out;
