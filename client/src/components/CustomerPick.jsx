import { useEffect, useId, useRef, useState } from "react";
import { applyCustomerQuery, matchCustomers, useTypedCustomerName } from "../customerSearch.js";

// Text search for a saved customer. The full list can be browsed without typing.
export default function CustomerPick({ customers = [], form, setForm, onPick }) {
  const listId = useId();
  const selected = customers.find((c) => c.id === form.customerId);
  const [query, setQuery] = useState(selected?.name || form.customerName || "");
  const [open, setOpen] = useState(false);
  const [browseAll, setBrowseAll] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef(null);
  const input = useRef(null);

  // Draft restore, edit, prefill, and site search all change the form from outside this field.
  useEffect(() => {
    const next = selected?.name || form.customerName || "";
    setQuery((cur) => (document.activeElement === input.current ? cur : next));
  }, [selected?.name, form.customerName, form.customerId]);

  const matches = matchCustomers(customers, browseAll ? "" : query);
  const browsing = browseAll || !query.trim();
  const typed = query.trim();
  const exactSaved = customers.some((c) => c.name.toLowerCase() === typed.toLowerCase());
  const canUseTyped = !!typed && !form.customerId && !exactSaved;

  function choose(customer) {
    onPick(customer.id);
    setQuery(customer.name);
    setBrowseAll(false);
    setOpen(false);
    setActive(0);
  }

  function useTyped() {
    if (!typed) return;
    setForm((f) => useTypedCustomerName(f, typed, customers));
    setQuery(typed);
    setBrowseAll(false);
    setOpen(false);
  }

  function commitTyped() {
    if (matches.length === 1 && matches[0].name.toLowerCase() === query.trim().toLowerCase()) {
      choose(matches[0]);
      return;
    }
    if (canUseTyped) useTyped();
  }

  function onChange(e) {
    const text = e.target.value;
    const previous = query;
    setQuery(text);
    setBrowseAll(false);
    setOpen(true);
    setActive(0);
    setForm((f) => applyCustomerQuery(f, text, customers, previous));
  }

  function onKeyDown(e) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min((open ? i : -1) + 1, Math.max(matches.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (open && matches[active]) choose(matches[active]);
      else commitTyped();
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  }

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  return (
    <div className="customer-pick" ref={box}>
      <div className="customer-pick-row">
        <input
          ref={input}
          className="customer-pick-input"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && matches[active] ? `${listId}-${matches[active].id}` : undefined}
          autoComplete="off"
          autoCorrect="off"
          spellCheck="false"
          enterKeyHint="search"
          placeholder="Type a name, or browse saved customers"
          value={query}
          onChange={onChange}
          onFocus={() => { setOpen(true); input.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }}
          onBlur={() => { if (browseAll) setBrowseAll(false); }}
          onKeyDown={onKeyDown}
        />
        {query || form.customerId ? (
          <button type="button" className="btn secondary customer-pick-clear" onClick={() => {
            setQuery("");
            setBrowseAll(false);
            setForm((f) => ({ ...applyCustomerQuery(f, "", customers, query), customerName: f.customerName && f.customerName !== query.trim() && f.customerName !== selected?.name ? f.customerName : "" }));
            setOpen(true);
            input.current?.focus();
          }}>Clear</button>
        ) : null}
      </div>
      <button type="button" className="btn secondary customer-pick-browse" onClick={() => { setBrowseAll(true); setOpen(true); setActive(0); }}>
        Browse saved customers
      </button>
      {canUseTyped ? (
        <button type="button" className="btn secondary customer-pick-browse" onClick={useTyped}>
          Use “{typed}” as a new customer
        </button>
      ) : null}
      {open ? (
        <ul className="customer-pick-list" id={listId} role="listbox" aria-label="Saved customers">
          {matches.map((customer, index) => (
            <li key={customer.id} role="presentation">
              <button
                type="button"
                id={`${listId}-${customer.id}`}
                role="option"
                aria-selected={form.customerId === customer.id || index === active}
                className={`customer-pick-option${index === active ? " active" : ""}`}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => choose(customer)}
              >
                <strong>{customer.name}</strong>
                {customer.phone || customer.mobile ? <span>{customer.phone || customer.mobile}</span> : null}
              </button>
            </li>
          ))}
          {!matches.length ? <li className="customer-pick-empty" role="status">{browsing ? "No saved customers." : `No saved customer matches “${typed}”. This name will be used on the stop.`}</li> : null}
          {matches.length && canUseTyped ? <li className="customer-pick-empty" role="status">Or use “{typed}” as a new customer.</li> : null}
        </ul>
      ) : null}
      {form.customerId ? <p className="muted customer-pick-chosen">Saved customer: {selected?.name || form.customerName}</p> : null}
    </div>
  );
}
