// Waste categories the model classifies into, and how a city maps them to bins.
// Cities in India use different bin systems, so the mapping lives in Remote Config
// (`city_rules_json`) and can change per deployment without shipping a new app.

export const CATEGORIES = [
  "wet",             // food scraps, peels, garden waste
  "dry_recyclable",  // clean paper, cardboard, PET/HDPE plastic, metal cans, glass
  "dry_reject",      // multilayer packets, soiled plastic, thermocol, ceramics
  "sanitary",        // diapers, pads, bandages, tissues with body fluids
  "hazardous",       // batteries (loose), paint, chemicals, CFL/tube lights, medicines
  "e_waste",         // chargers, cables, phones, PCBs, earphones, small appliances
  "unknown",
] as const;

export type Category = (typeof CATEGORIES)[number];

export type Bin = { name: string; color: string; note?: string };
export type CityRules = { label: string; bins: Record<Category, Bin> };

export const DEFAULT_RULES: CityRules = {
  label: "India SWM Rules 2016 (Bengaluru-style colours)",
  bins: {
    wet:            { name: "Green bin · Wet waste", color: "#2e9d4f", note: "Compostable" },
    dry_recyclable: { name: "Blue bin · Dry recyclable", color: "#2563eb", note: "Rinse and dry first" },
    dry_reject:     { name: "Black bin · Reject", color: "#3f3f46", note: "Goes to landfill — try to avoid buying" },
    sanitary:       { name: "Red bin · Sanitary", color: "#dc2626", note: "Wrap in paper, mark with a red dot" },
    hazardous:      { name: "Red bin · Domestic hazardous", color: "#b91c1c", note: "Keep separate, never in wet waste" },
    e_waste:        { name: "Yellow box · E-waste", color: "#ca8a04", note: "Hand to an authorised e-waste collector" },
    unknown:        { name: "Ask the station volunteer", color: "#71717a" },
  },
};

// Tone pattern the ESP32 speaker plays for each category (Hz, ms pairs).
export const CHIMES: Record<Category, number[]> = {
  wet: [523, 120, 659, 160],
  dry_recyclable: [659, 120, 784, 160],
  dry_reject: [392, 200],
  sanitary: [440, 120, 440, 120],
  hazardous: [880, 100, 440, 100, 880, 100],
  e_waste: [784, 100, 988, 100, 1175, 160],
  unknown: [330, 250],
};
