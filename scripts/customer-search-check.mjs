// Customer search helpers used by the New job form.
import assert from "node:assert/strict";
import { applyCustomerQuery, detachCustomer, matchCustomers } from "../client/src/customerSearch.js";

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
const switched = applyCustomerQuery(picked, "rino", customers);
assert.equal(switched.customerId, "");
assert.equal(switched.siteId, "");
assert.equal(switched.poNumber, "", "site PO is cleared with the previous customer");
assert.equal(switched.customerName, "Baker Office Rehab", "a partial match does not overwrite the stop name until there is no match");
assert.equal(switched.customerPhone, "");
assert.equal(switched.address, "");

const fresh = applyCustomerQuery(picked, "Brand New Hauler", customers);
assert.equal(fresh.customerId, "");
assert.equal(fresh.siteId, "");
assert.equal(fresh.customerName, "Brand New Hauler");
assert.equal(fresh.customerPhone, "");
assert.equal(fresh.address, "");

const cleared = detachCustomer(picked, customers);
assert.equal(cleared.customerId, "");
assert.equal(cleared.siteId, "");
assert.equal(cleared.poNumber, "");

const kept = applyCustomerQuery(picked, "Baker Office Rehab", customers);
assert.equal(kept.customerId, "c1");
assert.equal(kept.siteId, "s1");

console.log("customer-search-check ok");
