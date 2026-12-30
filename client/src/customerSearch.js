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

// A stop name stays put only when the user typed it in Name on the stop.
// Otherwise the name the job saves follows the Customer box.
export function stopNameFollowsBox(form, previousQuery, customers = []) {
  const name = String(form?.customerName || "");
  if (!name) return true;
  const selected = (customers || []).find((c) => c.id === form.customerId);
  if (selected && name === selected.name) return true;
  return name === String(previousQuery || "").trim();
}

// Typing replaces a previous selection as soon as the text is no longer that customer's name.
// The stop name follows the box unless Name on the stop was edited on purpose.
export function applyCustomerQuery(form, query, customers = [], previousQuery = "") {
  const text = String(query || "");
  const selected = (customers || []).find((c) => c.id === form.customerId);
  if (selected && selected.name === text) return form;
  const follows = stopNameFollowsBox(form, previousQuery, customers);
  const next = detachCustomer(form, customers);
  if (follows) next.customerName = text.trim();
  return next;
}

// Use the typed text as a new customer even when it is part of a saved customer's name.
export function useTypedCustomerName(form, query, customers = []) {
  const next = detachCustomer(form, customers);
  next.customerName = String(query || "").trim();
  return next;
}
