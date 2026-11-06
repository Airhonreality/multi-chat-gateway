/**
 * Fixtures de los conectores. Incluyen filas inválidas a propósito (precio no numérico, nombre
 * vacío, moneda no admitida, identificador repetido, fila malformada) para probar que una fila
 * mala no detiene la sincronización. Los datos son ficticios.
 */

export const MUEBLES_CSV_FILE = "muebles.csv";
export const ACABADOS_JSON_FILE = "acabados.json";

export const MUEBLES_CSV = [
  "ref,nombre,precio,moneda,sku,cat,ud,estado,color,actualizado",
  "MU-001,Mesa de roble,450.00,EUR,MR-001,Mesas,pieza,active,roble,2026-02-01T09:00:00Z",
  'MU-002,Silla nórdica,"65,50",EUR,SN-002,Sillas,pieza,active,haya,2026-02-01T09:05:00Z',
  "MU-003,Banco de pino,abc,EUR,BP-003,Bancos,ml,active,pino,2026-02-01T09:10:00Z",
  "MU-004,Armario empotrado,1.200,EUR,AE-004,Armarios,m2,active,blanco,2026-02-01T09:15:00Z",
  "MU-005,,80,EUR,EX-005,Mesas,pieza,active,roble,2026-02-01T09:20:00Z",
  "MU-006,Mesa auxiliar,90,EUR,MA-006,Mesas,pieza,active,lacado,2026-02-02T08:00:00Z",
  'MU-007,Taburete,"25,5",EUR,TB-007,Sillas,pieza,draft,haya,2026-02-02T08:10:00Z',
  "MU-008,Cama nido,300,XYZ,CN-008,Camas,pieza,active,,2026-02-02T08:20:00Z",
  'MU-009,"Puerta, lacada",150,EUR,PL-009,Puertas,pieza,active,blanco,2026-02-02T08:30:00Z',
  "MU-010,Tarima maciza,45,EUR,TM-010,Tarimas,m2,active,roble,2026-02-02T08:40:00Z",
  "MU-010,Tarima repetida,46,EUR,TM-010X,Tarimas,m2,active,roble,2026-02-02T08:50:00Z",
  "MU-011,Pared,12",
  "",
].join("\n");

/** Mesa de roble cambia de precio en la fuente: el fixture de cambios lo reemplaza. */
export const MUEBLES_CSV_PRICE_CHANGE = MUEBLES_CSV.replace("MU-001,Mesa de roble,450.00", "MU-001,Mesa de roble,520.00");

export const ACABADOS_JSON = JSON.stringify(
  [
    { id: "AC-1", nombre: "Barniz mate", precio: 12.5, moneda: "EUR", estado: "active", actualizado: "2026-02-03T10:00:00Z" },
    { id: "AC-2", nombre: "Lacado brillante", precio: "14,90", moneda: "EUR", estado: "active", actualizado: "2026-02-03T10:05:00Z" },
    { id: "AC-3", nombre: "Aceite natural", precio: "n/d", moneda: "EUR", estado: "active", actualizado: "2026-02-03T10:10:00Z" },
    "fila suelta que no es un objeto",
    { id: "AC-4", nombre: "Cera", precio: 3, moneda: "EUR", estado: "discontinued", actualizado: "2026-02-03T10:20:00Z" },
  ],
  null,
  2,
);

/** Mapeos de referencia para cada fixture (mismos nombres de columna que los fixtures). */
export const MUEBLES_MAPPING = {
  externalId: "ref",
  name: "nombre",
  price: "precio",
  currency: { column: "moneda" },
  sku: "sku",
  category: "cat",
  unit: "ud",
  status: "estado",
  attributes: ["color"],
} as const;

export const ACABADOS_MAPPING = {
  externalId: "id",
  name: "nombre",
  price: "precio",
  currency: { column: "moneda" },
  status: "estado",
} as const;

export const PROVEEDOR_MAPPING = {
  externalId: "id",
  name: "name",
  price: "price",
  currency: { value: "EUR" },
  sku: "sku",
} as const;

export const PROVEEDOR_UPDATED_AT_FIELD = "updated_at";

/** Registros de la API simulada del proveedor. PV-3 tiene un precio inválido. */
export const PROVEEDOR_RECORDS: Array<Record<string, unknown>> = [
  { id: "PV-1", name: "Puerta roble", price: 120.5, sku: "PR-1", updated_at: "2026-02-01T00:00:00Z" },
  { id: "PV-2", name: "Puerta haya", price: 98, sku: "PH-2", updated_at: "2026-02-02T00:00:00Z" },
  { id: "PV-3", name: "Puerta cristal", price: "consultar", sku: "PC-3", updated_at: "2026-02-03T00:00:00Z" },
  { id: "PV-4", name: "Marco liso", price: 35.25, sku: "ML-4", updated_at: "2026-02-04T00:00:00Z" },
  { id: "PV-5", name: "Tapajuntas", price: 4.9, sku: "TJ-5", updated_at: "2026-02-05T00:00:00Z" },
];
