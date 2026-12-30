// Customer search helpers used by the New job form.
import assert from "node:assert/strict";
import { applyCustomerQuery, detachCustomer, matchCustomers, useTypedCustomerName } from "../client/src/customerSearch.js";

const customers = [
  { id: "c1", name: "Baker Office Rehab", phone: "303-555-0155", sites: [{ id: "s1", address: "100 Main", poNumber: "PO-1" }] },
  { id: "c2", name: "RiNo Buildout", sites: [] },
  { id: "c3", name: "Highlands Kitchen", sites: [] },
];

assert.deepEqual(matchCustomers(customers, "baker").map((c) => c.id), ["c1"]);
assert.deepEqual(matchCustomers(customers, "KITCHEN").map((c) => c.id), ["c3"]);
assert.equal(matchCustomers(customers, "").length, 3, "blank query browses every saved customer");
assert.equal(matchCustomers(customers, "zzz").length, 0);

const picked = { customerId: "c1", customerName: "Baker Office Rehab", customerPhone: "303-555-0155", siteId: "s1", poNumber: "PO-1", address: "100 Main" };
const switched = applyCustomerQuery(picked, "rino", customers, "Baker Office Rehab");
assert.equal(switched.customerId, "");
assert.equal(switched.siteId, "");
assert.equal(switched.poNumber, "", "site PO is cleared with the previous customer");
assert.equal(switched.customerName, "rino", "the stop name follows the Customer box");
assert.equal(switched.customerPhone, "");
assert.equal(switched.address, "");

const fresh = applyCustomerQuery(picked, "Brand New Hauler", customers, "Baker Office Rehab");
assert.equal(fresh.customerId, "");
assert.equal(fresh.siteId, "");
assert.equal(fresh.customerName, "Brand New Hauler");
assert.equal(fresh.customerPhone, "");
assert.equal(fresh.address, "");

const shortened = applyCustomerQuery(fresh, "baker", customers, "Brand New Hauler");
assert.equal(shortened.customerName, "baker", "backspacing onto a match updates the stop name");
assert.equal(shortened.customerId, "");

const custom = applyCustomerQuery({ ...picked, customerName: "Baker north gate" }, "rino", customers, "Baker Office Rehab");
assert.equal(custom.customerName, "Baker north gate", "a name edited on the stop is kept");
assert.equal(custom.customerId, "");
assert.equal(custom.siteId, "");

const typed = useTypedCustomerName(picked, "Baker", customers);
assert.equal(typed.customerId, "");
assert.equal(typed.siteId, "");
assert.equal(typed.customerName, "Baker");

const cleared = detachCustomer(picked, customers);
assert.equal(cleared.customerId, "");
assert.equal(cleared.siteId, "");
assert.equal(cleared.poNumber, "");

const kept = applyCustomerQuery(picked, "Baker Office Rehab", customers, "Baker Office Rehab");
assert.equal(kept.customerId, "c1");
assert.equal(kept.siteId, "s1");
assert.equal(kept.customerName, "Baker Office Rehab");

console.log("customer-search-check ok");
