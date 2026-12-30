// Customer name search for the New job form. Matching is case-insensitive and uses any part of the saved name.

export function matchCustomers(customers, query) {
  const q = String(query || "").trim().toLowerCase();
  const list = Array.isArray(customers) ? customers : [];
  if (!q) return list;
  return list.filter((c) => String(c?.name || "").toLowerCase().includes(q));
}

// Drop the saved customer and any site/PO that came with that customer. A typed PO with no site stays.
export function detachCustomer(form, customers = []) {
  const selected = (customers || []).find((c) => c.id === form.customerId);
  const site = (selected?.sites || []).find((s) => s.id === form.siteId);
  const poFromSite = site && String(form.poNumber || "") === String(site.poNumber || "");
  const phoneFromCustomer = selected && (form.customerPhone === selected.phone || form.customerPhone === selected.mobile);
  const addressFromCustomer = selected && (
    (site && form.address === site.address)
    || (selected.sites || []).some((s) => s.address === form.address)
  );
  return {
    ...form,
    customerId: "",
    siteId: "",
    poNumber: poFromSite ? "" : (form.poNumber || ""),
    customerPhone: phoneFromCustomer ? "" : (form.customerPhone || ""),
    address: addressFromCustomer ? "" : (form.address || ""),
  };
}

// Typing replaces a previous selection as soon as the text is no longer that customer's name.
// A query with no saved match becomes the name on the stop, so it does not have to be typed again.
export function applyCustomerQuery(form, query, customers = []) {
  const text = String(query || "");
  const selected = (customers || []).find((c) => c.id === form.customerId);
  if (selected && selected.name === text) return form;
  const next = detachCustomer(form, customers);
  const matches = matchCustomers(customers, text);
  if (!text.trim() || !matches.length) next.customerName = text.trim();
  return next;
}
