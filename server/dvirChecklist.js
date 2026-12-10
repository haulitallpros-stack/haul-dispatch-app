// Default DVIR checklist: sections and items for a roll-off truck.
// Wording follows 49 CFR 396.11(a)(1) (parts and accessories the report must cover), standard CDL
// pre-trip items, and roll-off specific equipment. The office can edit all of it in the app.
// `unsafe` means a failure on that item is always treated as "out of service / unsafe to drive".

export const DVIR_SECTIONS = [
  ["sec-required", "Required parts and accessories (49 CFR 396.11)"],
  ["sec-engine", "Engine compartment"],
  ["sec-cab", "Cab, gauges and glass"],
  ["sec-chassis", "Chassis, suspension and fuel"],
  ["sec-paper", "Paperwork"],
  ["sec-rolloff", "Roll-off equipment"],
];

// [id, sectionId, label, details, unsafe, regRef]
export const DVIR_ITEMS = [
  ["item-brakes", "sec-required", "Service brakes, including air lines and connections", "Pedal holds and the truck does not pull. Air lines, hoses and trailer brake connections not leaking, chafed or loose.", 1, "396.11(a)(1)(i)"],
  ["item-parking", "sec-required", "Parking brake", "Sets and holds on a grade.", 1, "396.11(a)(1)(ii)"],
  ["item-steering", "sec-required", "Steering mechanism", "No excess play or binding. Steering wheel, linkage and power steering hoses secure, no leaks.", 1, "396.11(a)(1)(iii)"],
  ["item-lights", "sec-required", "Lighting devices and reflectors", "Head, tail, brake, turn, hazard, clearance and marker lights, reflectors and plate light work and are clean.", 0, "396.11(a)(1)(iv)"],
  ["item-tires", "sec-required", "Tires", "Tread, inflation, no cuts, bulges or exposed cord. Valve stems and caps in place.", 1, "396.11(a)(1)(v)"],
  ["item-horn", "sec-required", "Horn", "Audible from the cab.", 0, "396.11(a)(1)(vi)"],
  ["item-wipers", "sec-required", "Windshield wipers", "Blades intact, wipe clean, washer sprays.", 0, "396.11(a)(1)(vii)"],
  ["item-mirrors", "sec-required", "Rear-vision mirrors", "Clean, tight, and a full view on both sides.", 0, "396.11(a)(1)(viii)"],
  ["dvir-coupling", "sec-required", "Coupling devices", "Pintle hook or hitch, safety chains and connections if towing. Pass if you are not towing.", 1, "396.11(a)(1)(ix)"],
  ["dvir-wheels", "sec-required", "Wheels and rims", "Lug nuts tight, no cracks, bent or missing parts, no rust trails, hubs not leaking.", 1, "396.11(a)(1)(x)"],
  ["item-extinguisher", "sec-required", "Emergency equipment: fire extinguisher", "Charged, pin intact, mounted within reach.", 0, "396.11(a)(1)(xi)"],
  ["item-emergency", "sec-required", "Emergency equipment: warning triangles", "Three reflective triangles (or approved flares) are on the truck.", 0, "396.11(a)(1)(xi)"],
  ["dvir-fuses", "sec-required", "Emergency equipment: spare fuses", "Spare fuses (or resettable circuit breakers) are on the truck.", 0, "396.11(a)(1)(xi)"],

  ["item-fluids", "sec-engine", "Fluid levels", "Oil, coolant, power steering and washer fluid at the right level.", 0, ""],
  ["dvir-belts", "sec-engine", "Belts", "Fan, alternator and pump belts tight, no cracks or fraying.", 0, ""],
  ["dvir-hoses", "sec-engine", "Hoses", "Coolant, heater and air hoses not cracked, bulging or rubbing.", 0, ""],
  ["dvir-leaks", "sec-engine", "Leaks", "No fresh oil, coolant, fuel or hydraulic fluid under the engine or truck.", 0, ""],

  ["dvir-air-buildup", "sec-cab", "Air pressure build-up and low-air warning", "Air builds to governor cut-out. Low-pressure warning sounds and the light comes on. No fast drop with the brakes applied.", 1, ""],
  ["dvir-abs", "sec-cab", "ABS warning light", "Comes on at start-up and goes out. Stays on means fail.", 0, ""],
  ["dvir-gauges", "sec-cab", "Gauges and warning lights", "Oil pressure, temperature, voltage and fuel read normal. No warning lights on.", 0, ""],
  ["dvir-glass", "sec-cab", "Windshield and glass", "No cracks or damage in the driver's view. Glass clean.", 0, ""],
  ["dvir-seatbelt", "sec-cab", "Seat belt", "Latches, retracts, and is not frayed.", 1, ""],
  ["dvir-doors", "sec-cab", "Doors", "Open, close and latch securely. Steps and handholds secure.", 0, ""],

  ["dvir-suspension", "sec-chassis", "Suspension", "Springs, mounts, U-bolts and shocks intact. No cracked or missing leaves.", 1, ""],
  ["dvir-exhaust", "sec-chassis", "Exhaust system", "Secure, no leaks, nothing loose or hanging.", 0, ""],
  ["dvir-frame", "sec-chassis", "Frame", "No cracks, bends or broken welds in the frame or crossmembers.", 1, ""],
  ["dvir-fuel", "sec-chassis", "Fuel tank and cap", "Tank secure and not leaking, cap on tight.", 0, ""],
  ["dvir-airtanks", "sec-chassis", "Air tanks drained", "Drained of moisture and oil. Drain valves closed.", 0, ""],
  ["dvir-driveshaft", "sec-chassis", "Drive shaft and U-joints", "No play, no missing parts, guards in place.", 0, ""],

  ["dvir-registration", "sec-paper", "Registration", "Current registration card is in the cab.", 0, ""],
  ["dvir-insurance", "sec-paper", "Insurance", "Current insurance card is in the cab.", 0, ""],
  ["dvir-inspection-paper", "sec-paper", "Annual inspection", "Current annual inspection report or decal is on the truck.", 0, ""],

  ["item-hoist", "sec-rolloff", "Hoist and hydraulic cylinders", "Cylinders raise and lower smoothly, no drift, no leaks.", 1, ""],
  ["dvir-hyd-lines", "sec-rolloff", "Hydraulic lines, fittings and leaks", "Hoses and fittings not cracked, chafed or weeping.", 0, ""],
  ["item-cables", "sec-rolloff", "Cable, hook and winch", "Cable not frayed or kinked, hook and latch intact, winch holds.", 1, ""],
  ["dvir-rails", "sec-rolloff", "Rails and rollers", "Subframe rails straight. Rear rollers turn freely, no cracks.", 0, ""],
  ["dvir-lockdowns", "sec-rolloff", "Container lock-downs and hold-downs", "Latches, hooks and hold-downs engage and hold the can.", 1, ""],
  ["item-tarp", "sec-rolloff", "Tarp system", "Tarp not torn, arms and motor work, straps and tie-downs are on the truck.", 0, ""],
  ["dvir-pto", "sec-rolloff", "PTO", "Engages and disengages, no grinding or unusual noise.", 0, ""],
  ["item-alarm", "sec-rolloff", "Backup alarm", "Sounds in reverse.", 0, ""],
];

// The stock items this app shipped with before the DVIR rebuild. Only items that still match exactly
// are refreshed to the new wording. Anything the office edited is left alone.
export const OLD_STOCK = {
  "item-brakes": ["Service brakes", "Pedal pressure holds and the truck does not pull"],
  "item-parking": ["Parking brake", "Sets and holds on a grade"],
  "item-tires": ["Tires and wheels", "Tread, pressure, lug nuts, no cuts or bulges"],
  "item-lights": ["Lights and reflectors", "Head, tail, brake, turn, markers, and plate light"],
  "item-horn": ["Horn", "Audible from the cab"],
  "item-mirrors": ["Mirrors", "Clean, tight, and a full view"],
  "item-wipers": ["Windshield and wipers", "Glass clear, blades wipe, washer works"],
  "item-fluids": ["Fluids", "Oil, coolant, and hydraulic fluid. No fresh leaks"],
  "item-hoist": ["Hoist and hydraulics", "Cylinders, hoses, no drift, controls respond"],
  "item-cables": ["Cables and chains", "Hoist cable, container chains, hooks not stretched"],
  "item-tarp": ["Tarp and tie-downs", "Tarp intact, straps on the truck"],
  "item-extinguisher": ["Fire extinguisher", "Charged, pin intact, mounted in reach"],
  "item-alarm": ["Backup alarm", "Sounds in reverse"],
  "item-steering": ["Steering and suspension", "No excess play, springs and mounts intact"],
  "item-emergency": ["Emergency gear", "Triangles or flares, and the accident packet"],
};
