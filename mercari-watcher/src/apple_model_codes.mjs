const A_GROUPS = [
  ["ipad-8", "iPad 8", false, ["A2270"]],
  ["ipad-8", "iPad 8 Cel", true, ["A2428", "A2429", "A2430"]],
  ["ipad-9", "iPad 9", false, ["A2602"]],
  ["ipad-9", "iPad 9 Cel", true, ["A2603", "A2604", "A2605"]],
  ["ipad-10", "iPad 10", false, ["A2696"]],
  ["ipad-10", "iPad 10 Cel", true, ["A2757", "A2777"]],
  ["ipad-11", "iPad 11 (A16)", false, ["A3354"]],
  ["ipad-11", "iPad 11 (A16) Cel", true, ["A3355", "A3356"]],
  ["ipad-mini-6", "iPad mini 6", false, ["A2567"]],
  ["ipad-mini-6", "iPad mini 6 Cel", true, ["A2568", "A2569"]],
  ["ipad-mini-7", "iPad mini 7 (A17 Pro)", false, ["A2993"]],
  ["ipad-mini-7", "iPad mini 7 (A17 Pro) Cel", true, ["A2995", "A2996"]],
  ["ipad-air-4", "iPad Air 4", false, ["A2316"]],
  ["ipad-air-4", "iPad Air 4 Cel", true, ["A2324", "A2325", "A2072"]],
  ["ipad-air-5", "iPad Air 5 (M1)", false, ["A2588"]],
  ["ipad-air-5", "iPad Air 5 (M1) Cel", true, ["A2589", "A2591"]],
  ["ipad-air-11-m2", "iPad Air 11\" M2", false, ["A2902"]],
  ["ipad-air-11-m2", "iPad Air 11\" M2 Cel", true, ["A2903", "A2904"]],
  ["ipad-air-13-m2", "iPad Air 13\" M2", false, ["A2898"]],
  ["ipad-air-13-m2", "iPad Air 13\" M2 Cel", true, ["A2899", "A2900"]],
  ["ipad-air-11-m3", "iPad Air 11\" M3", false, ["A3266"]],
  ["ipad-air-11-m3", "iPad Air 11\" M3 Cel", true, ["A3267", "A3270"]],
  ["ipad-air-13-m3", "iPad Air 13\" M3", false, ["A3268"]],
  ["ipad-air-13-m3", "iPad Air 13\" M3 Cel", true, ["A3269", "A3271"]],
  ["ipad-pro-11-g2", "iPad Pro 11\" Gen 2", false, ["A2228"]],
  ["ipad-pro-11-g2", "iPad Pro 11\" Gen 2 Cel", true, ["A2068", "A2230", "A2231"]],
  ["ipad-pro-129-g4", "iPad Pro 12.9\" Gen 4", false, ["A2229"]],
  ["ipad-pro-129-g4", "iPad Pro 12.9\" Gen 4 Cel", true, ["A2069", "A2232", "A2233"]],
  ["ipad-pro-11-m1", "iPad Pro 11\" M1", false, ["A2377"]],
  ["ipad-pro-11-m1", "iPad Pro 11\" M1 Cel", true, ["A2459", "A2301", "A2460"]],
  ["ipad-pro-129-m1", "iPad Pro 12.9\" M1", false, ["A2378"]],
  ["ipad-pro-129-m1", "iPad Pro 12.9\" M1 Cel", true, ["A2461", "A2379", "A2462"]],
  ["ipad-pro-11-m2", "iPad Pro 11\" M2", false, ["A2759"]],
  ["ipad-pro-11-m2", "iPad Pro 11\" M2 Cel", true, ["A2435", "A2761", "A2762"]],
  ["ipad-pro-129-m2", "iPad Pro 12.9\" M2", false, ["A2436"]],
  ["ipad-pro-129-m2", "iPad Pro 12.9\" M2 Cel", true, ["A2764", "A2437", "A2766"]],
  ["ipad-pro-11-m4", "iPad Pro 11\" M4", false, ["A2836"]],
  ["ipad-pro-11-m4", "iPad Pro 11\" M4 Cel", true, ["A2837", "A3006"]],
  ["ipad-pro-13-m4", "iPad Pro 13\" M4", false, ["A2925"]],
  ["ipad-pro-13-m4", "iPad Pro 13\" M4 Cel", true, ["A2926", "A3007"]],
  ["ipad-pro-11-m5", "iPad Pro 11\" M5", false, ["A3357"]],
  ["ipad-pro-11-m5", "iPad Pro 11\" M5 Cel", true, ["A3358", "A3359"]],
  ["ipad-pro-13-m5", "iPad Pro 13\" M5", false, ["A3360"]],
  ["ipad-pro-13-m5", "iPad Pro 13\" M5 Cel", true, ["A3361", "A3362"]],
  ["aw-s1", "AW S1", false, ["A1553", "A1554", "A1802", "A1803"]],
  ["aw-s2", "AW S2", false, ["A1757", "A1758", "A1816", "A1817"]],
  ["aw-s3", "AW S3 GPS", false, ["A1858", "A1859"]],
  ["aw-s3", "AW S3 Cel", true, ["A1860", "A1861", "A1889", "A1890", "A1891", "A1892"]],
  ["aw-s4", "AW S4 GPS", false, ["A1977", "A1978"]],
  ["aw-s4", "AW S4 Cel", true, ["A1975", "A1976", "A2007", "A2008"]],
  ["aw-s5", "AW S5 GPS", false, ["A2092", "A2093"]],
  ["aw-s5", "AW S5 Cel", true, ["A2094", "A2095", "A2156", "A2157"]],
  ["aw-se-1", "AW SE 1 GPS", false, ["A2351", "A2352"]],
  ["aw-se-1", "AW SE 1 Cel", true, ["A2353", "A2354", "A2355", "A2356"]],
  ["aw-s6", "AW S6 GPS", false, ["A2291", "A2292"]],
  ["aw-s6", "AW S6 Cel", true, ["A2293", "A2294", "A2375", "A2376"]],
  ["aw-s7", "AW S7 GPS", false, ["A2473", "A2474"]],
  ["aw-s7", "AW S7 Cel", true, ["A2475", "A2476", "A2477", "A2478"]],
  ["aw-se-2", "AW SE 2 GPS", false, ["A2722", "A2723"]],
  ["aw-se-2", "AW SE 2 Cel", true, ["A2724", "A2725", "A2726", "A2727", "A2855", "A2856"]],
  ["aw-s8", "AW S8 GPS", false, ["A2770", "A2771"]],
  ["aw-s8", "AW S8 Cel", true, ["A2772", "A2773", "A2774", "A2775", "A2857", "A2858"]],
  ["aw-s9", "AW S9 GPS", false, ["A2978", "A2980"]],
  ["aw-s9", "AW S9 Cel", true, ["A2982", "A2983", "A2984", "A2985"]],
  ["aw-s10", "AW S10 GPS", false, ["A2997", "A2999"]],
  ["aw-s10", "AW S10 Cel", true, ["A3001", "A3002", "A3003", "A3004"]],
  ["aw-s11", "AW S11 GPS", false, ["A3331", "A3333"]],
  ["aw-s11", "AW S11 Cel", true, ["A3335", "A3337"]],
  ["aw-se-3", "AW SE 3 GPS", false, ["A3325", "A3327"]],
  ["aw-se-3", "AW SE 3 Cel", true, ["A3328", "A3329"]],
  ["aw-ultra-1", "AW Ultra 1", true, ["A2622", "A2684", "A2859"]],
  ["aw-ultra-2", "AW Ultra 2", true, ["A2986", "A2987"]],
  ["aw-ultra-3", "AW Ultra 3", true, ["A3281", "A3282"]],
  ["mk-folio", "Magic Keyboard Folio (iPad 10/A16)", false, ["A2695"]],
  ["mk-11", "Magic Keyboard 11\" (Pro 1-4 / Air 4-5 / Air M2)", false, ["A2261"]],
  ["mk-11-air-m3", "Magic Keyboard 11\" iPad Air (M3/M4)", false, ["A3339"]],
  ["mk-11-m4", "Magic Keyboard 11\" iPad Pro (M4/M5)", false, ["A2975"]],
  ["mk-129", "Magic Keyboard 12.9\" (Pro 3-6 / Air 13\" M2)", false, ["A2480", "A1998"]],
  ["mk-13-air-m3", "Magic Keyboard 13\" iPad Air (M3/M4)", false, ["A3340"]],
  ["mk-13", "Magic Keyboard 13\" iPad Pro (M4/M5)", false, ["A2974"]],
  ["mba-m1", "MacBook Air M1", false, ["A2337"]],
  ["mba-m2", "MacBook Air M2", false, ["A2681", "A2941"]],
  ["mbp-m1", "MacBook Pro M1", false, ["A2338", "A2442", "A2485"]],
];

const JP_PART_GROUPS = [
  ["ipad-8", "iPad 8 32GB Wi-Fi", 32, false, ["MYL92J/A", "MYLA2J/A", "MYLC2J/A"]],
  ["ipad-8", "iPad 8 128GB Wi-Fi", 128, false, ["MYLD2J/A", "MYLE2J/A", "MYLF2J/A"]],
  ["ipad-9", "iPad 9 64GB Wi-Fi", 64, false, ["MK2K3J/A", "MK2L3J/A"]],
  ["ipad-9", "iPad 9 256GB Wi-Fi", 256, false, ["MK2N3J/A", "MK2P3J/A"]],
  ["ipad-9", "iPad 9 64GB Cel", 64, true, ["MK473J/A", "MK493J/A"]],
  ["ipad-9", "iPad 9 256GB Cel", 256, true, ["MK4E3J/A", "MK4H3J/A"]],
  ["ipad-10", "iPad 10 64GB Wi-Fi", 64, false, ["MPQ03J/A", "MPQ13J/A", "MPQ23J/A", "MPQ33J/A"]],
  ["ipad-10", "iPad 10 256GB Wi-Fi", 256, false, ["MPQ83J/A", "MPQ93J/A", "MPQA3J/A", "MPQC3J/A"]],
  ["ipad-10", "iPad 10 64GB Cel", 64, true, ["MQ6J3J/A", "MQ6K3J/A", "MQ6L3J/A", "MQ6M3J/A"]],
  ["ipad-10", "iPad 10 256GB Cel", 256, true, ["MQ6T3J/A", "MQ6U3J/A", "MQ6V3J/A", "MQ6W3J/A"]],
  ["ipad-11", "iPad 11 (A16) 128GB Wi-Fi", 128, false, ["MD3Y4J/A", "MD4A4J/A", "MD4D4J/A", "MD4E4J/A"]],
  ["ipad-11", "iPad 11 (A16) 256GB Wi-Fi", 256, false, ["MD4G4J/A", "MD4H4J/A", "MD4J4J/A", "MD4P4J/A"]],
  ["ipad-air-4", "iPad Air 4 64GB Wi-Fi", 64, false, ["MYFM2J/A", "MYFN2J/A", "MYFP2J/A", "MYFQ2J/A", "MYFR2J/A"]],
  ["ipad-air-4", "iPad Air 4 256GB Wi-Fi", 256, false, ["MYFT2J/A", "MYFW2J/A", "MYFX2J/A", "MYFY2J/A", "MYG02J/A"]],
  ["ipad-air-5", "iPad Air 5 64GB Wi-Fi", 64, false, ["MM9C3J/A", "MM9D3J/A", "MM9E3J/A", "MM9F3J/A", "MM9L3J/A"]],
  ["ipad-air-5", "iPad Air 5 256GB Wi-Fi", 256, false, ["MM9M3J/A", "MM9N3J/A", "MM9P3J/A", "MM9Q3J/A", "MM9R3J/A"]],
  ["ipad-mini-6", "iPad mini 6 64GB Wi-Fi", 64, false, ["MK7M3J/A", "MK7P3J/A", "MK7R3J/A", "MK7T3J/A"]],
  ["mk-folio", "Magic Keyboard Folio JP", 0, false, ["MQDP3J/A"]],
  ["mk-11", "Magic Keyboard 11\" JP", 0, false, ["MXQT2J/A", "MJQJ3J/A"]],
  ["mk-11-air-m3", "Magic Keyboard 11\" Air M3 JP", 0, false, ["MDFV4J/A"]],
  ["mk-129", "Magic Keyboard 12.9\" JP", 0, false, ["MXQU2J/A", "MJQK3J/A", "MJQL3J/A"]],
  ["mk-11-m4", "Magic Keyboard 11\" M4 JP", 0, false, ["MWR23J/A", "MWR03J/A"]],
  ["mk-13", "Magic Keyboard 13\" M4 JP", 0, false, ["MWR53J/A", "MWR43J/A"]],
  ["mba-m1", "MacBook Air M1 256GB", 256, false, ["MGN63J/A", "MGN93J/A", "MGND3J/A"]],
  ["mba-m1", "MacBook Air M1 512GB", 512, false, ["MGN73J/A", "MGNA3J/A", "MGNE3J/A"]],
  ["mba-m2", "MacBook Air M2 256GB", 256, false, ["MLXW3J/A", "MLXY3J/A", "MLY13J/A", "MLY33J/A"]],
  ["mba-m2", "MacBook Air M2 512GB", 512, false, ["MLXX3J/A", "MLY03J/A", "MLY23J/A", "MLY43J/A"]],
  ["mbp-m1", "MacBook Pro M1 256GB", 256, false, ["MYD82J/A", "MYDA2J/A"]],
  ["mbp-m1", "MacBook Pro M1 512GB", 512, false, ["MYD92J/A", "MYDC2J/A"]],
];

export const APPLE_A_MODEL_MAP = new Map();
for (const [rowId, label, cellular, codes] of A_GROUPS) {
  for (const code of codes) {
    APPLE_A_MODEL_MAP.set(code, { code, rowId, label, gb: null, cellular });
  }
}

export const APPLE_JP_PART_MAP = new Map();
for (const [rowId, label, gb, cellular, codes] of JP_PART_GROUPS) {
  for (const code of codes) {
    APPLE_JP_PART_MAP.set(code, { code, rowId, label, gb: gb || null, cellular });
  }
}

/** Detect an Apple hardware model number (Axxxx) or Japan part number (xxxxxJ/A) from text. */
export function detectAppleModelCode(input) {
  const nfkc = String(input || "").normalize("NFKC").toUpperCase();
  if (!nfkc) return null;
  for (const m of nfkc.matchAll(/\b([A-Z0-9]{5,6}J\/A)\b/g)) {
    const hit = APPLE_JP_PART_MAP.get(m[1]);
    if (hit) return hit;
  }
  for (const m of nfkc.matchAll(/\b(A\d{4})\b/g)) {
    const hit = APPLE_A_MODEL_MAP.get(m[1]);
    if (hit) return hit;
  }
  return null;
}
