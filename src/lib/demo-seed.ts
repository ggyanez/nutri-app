import "server-only";
import type { InStatement } from "@libsql/client";
import { CATALOG } from "./catalog";
import { cleanUnits, type UnitKind } from "./foods";
import { addDays, dayKey } from "./time";

// Sample diary for the demo deployment: two weeks of ordinary days built only
// from catalog foods (USDA values, never typed by hand), plus two saved
// meals. Dates are relative to the moment of the reset, so "today" always has
// entries, and a fixed PRNG seed keeps every reset identical.

const FOOD_KEYS = [
  "cafe-infusion", "leche-descremada", "pan-lactal-integral", "queso-port-salut",
  "yogur-natural-descremado", "granola", "banana", "manzana", "mandarina", "nueces",
  "pechuga-de-pollo-sin-piel-cocida", "arroz-blanco-cocido", "arroz-integral-cocido",
  "lechuga", "tomate", "aceite-de-oliva", "fideos-secos-cocidos", "salsa-de-tomate",
  "queso-parmesano-rallado", "lentejas-cocidas", "bife-de-chorizo-a-la-parrilla",
  "papa-al-horno", "papa-hervida", "salmon-rosado-cocido", "brocoli-hervido",
  "huevo-revuelto", "huevo-duro", "zapallo-anco-al-horno", "atun-en-lata-al-natural",
  "dulce-de-leche",
];

/** [catalog key, unit kind, how many of that unit] */
type Item = [string, UnitKind, number];

const SAVED_MEALS: { name: string; items: Item[] }[] = [
  {
    name: "Desayuno de siempre",
    items: [["yogur-natural-descremado", "cup", 1], ["granola", "cup", 0.5], ["banana", "unit", 1]],
  },
  {
    name: "Ensalada completa",
    items: [
      ["lechuga", "cup", 2], ["tomate", "unit", 1], ["huevo-duro", "unit", 1],
      ["atun-en-lata-al-natural", "package", 1], ["aceite-de-oliva", "tbsp", 1],
    ],
  },
];

const BREAKFASTS: Item[][] = [
  [["cafe-infusion", "cup", 1], ["leche-descremada", "tbsp", 3], ["pan-lactal-integral", "breadSlice", 2], ["queso-port-salut", "slice", 2]],
];
const LUNCHES: Item[][] = [
  [["pechuga-de-pollo-sin-piel-cocida", "unit", 1], ["arroz-blanco-cocido", "cup", 1], ["lechuga", "cup", 1], ["tomate", "unit", 1], ["aceite-de-oliva", "tbsp", 1]],
  [["fideos-secos-cocidos", "cup", 1.5], ["salsa-de-tomate", "cup", 0.5], ["queso-parmesano-rallado", "tbsp", 1]],
  [["lentejas-cocidas", "cup", 1], ["arroz-integral-cocido", "cup", 0.5]],
  [["bife-de-chorizo-a-la-parrilla", "unit", 1], ["papa-al-horno", "unit", 1], ["lechuga", "cup", 1]],
];
const SNACKS: Item[][] = [
  [["manzana", "unit", 1]],
  [["mandarina", "unit", 2]],
  [["nueces", "handful", 1]],
  [["cafe-infusion", "cup", 1], ["pan-lactal-integral", "breadSlice", 1], ["dulce-de-leche", "tbsp", 1]],
];
const DINNERS: Item[][] = [
  [["salmon-rosado-cocido", "unit", 1], ["brocoli-hervido", "cup", 1], ["papa-hervida", "unit", 1]],
  [["huevo-revuelto", "unit", 2], ["pan-lactal-integral", "breadSlice", 2], ["tomate", "unit", 1]],
  [["pechuga-de-pollo-sin-piel-cocida", "unit", 1], ["zapallo-anco-al-horno", "cup", 1]],
];
const HISTORY_DAYS = 14;

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Argentina has no DST, so a fixed offset is exact.
function atLocal(key: string, hour: number, minute: number): string {
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return new Date(`${key}T${hh}:${mm}:00-03:00`).toISOString();
}

/** Statements that wipe the diary, foods and meals and load the sample data. Run as one write batch. */
export function demoResetStatements(now = new Date()): InStatement[] {
  const nowIso = now.toISOString();
  const foods = FOOD_KEYS.map((key, i) => {
    const item = CATALOG.find((f) => f.key === key);
    if (!item) throw new Error(`Demo seed: ${key} is not in the catalog`);
    return { id: i + 1, item, units: cleanUnits(item.units) };
  });
  const byKey = new Map(foods.map((f) => [f.item.key, f]));

  function portion([key, kind, count]: Item): { foodId: number; quantity: number } {
    const food = byKey.get(key)!;
    const unit = food.units.find((u) => u.kind === kind);
    if (!unit) throw new Error(`Demo seed: ${key} has no ${kind}`);
    return { foodId: food.id, quantity: Math.round(unit.quantity * count) };
  }

  const statements: InStatement[] = [
    "DELETE FROM entries",
    "DELETE FROM meal_items",
    "DELETE FROM meals",
    "DELETE FROM foods",
    ...foods.map(({ id, item, units }) => ({
      sql: `INSERT INTO foods (id, catalog_key, name, source, unit, kcal, protein, carbs, fat,
                               units, created_at, updated_at)
            VALUES (?, ?, ?, 'catalog', ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [id, item.key, item.name, item.unit, item.kcal, item.protein, item.carbs, item.fat,
        JSON.stringify(units), nowIso, nowIso],
    })),
  ];

  SAVED_MEALS.forEach((meal, i) => {
    statements.push({
      sql: "INSERT INTO meals (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
      args: [i + 1, meal.name, nowIso, nowIso],
    });
    meal.items.forEach((item, position) => {
      const { foodId, quantity } = portion(item);
      statements.push({
        sql: "INSERT INTO meal_items (meal_id, food_id, quantity, position) VALUES (?, ?, ?, ?)",
        args: [i + 1, foodId, quantity, position],
      });
    });
  });

  const random = mulberry32(20261003);
  const pick = <T,>(list: T[]) => list[Math.floor(random() * list.length)];
  const today = dayKey(now);

  function log(items: Item[], eatenAt: string, group: { id: string; name: string } | null) {
    if (new Date(eatenAt) > now) return;
    for (const item of items) {
      const { foodId, quantity } = portion(item);
      statements.push({
        sql: `INSERT INTO entries (food_id, quantity, eaten_at, group_id, group_name,
                                   created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        args: [foodId, quantity, eatenAt, group?.id ?? null, group?.name ?? null, eatenAt, eatenAt],
      });
    }
  }

  for (let daysAgo = HISTORY_DAYS - 1; daysAgo >= 0; daysAgo--) {
    const key = addDays(today, -daysAgo);
    const minute = () => Math.floor(random() * 12) * 5;

    if (random() < 0.6) {
      const meal = SAVED_MEALS[0];
      log(meal.items, atLocal(key, 8, minute()), { id: `demo-${key}-breakfast`, name: meal.name });
    } else {
      log(pick(BREAKFASTS), atLocal(key, 8, minute()), null);
    }

    if (random() < 0.25) {
      const meal = SAVED_MEALS[1];
      log(meal.items, atLocal(key, 13, minute()), { id: `demo-${key}-lunch`, name: meal.name });
    } else {
      log(pick(LUNCHES), atLocal(key, 13, minute()), null);
    }

    if (random() < 0.7) log(pick(SNACKS), atLocal(key, 17, minute()), null);
    log(pick(DINNERS), atLocal(key, 21, minute()), null);
  }

  return statements;
}
