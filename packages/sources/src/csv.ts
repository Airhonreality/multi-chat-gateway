import { SourceConnectorError } from "./errors";

/**
 * Lector CSV (RFC 4180 razonable): comillas dobles con escape "", campos con saltos de línea,
 * CRLF o LF, BOM inicial y líneas vacías ignoradas. Sin dependencias.
 */
export interface CsvTable {
  header: string[];
  /** Registros de datos, sin cabecera. Cada uno conserva sus celdas tal cual llegan. */
  records: string[][];
}

export function parseCsv(input: string, delimiter: string): CsvTable {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  const endField = (): void => {
    record.push(field);
    field = "";
  };
  const endRecord = (): void => {
    endField();
    if (!(record.length === 1 && record[0] === "")) records.push(record);
    record = [];
  };

  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "") {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === delimiter) {
      endField();
      i++;
      continue;
    }
    if (ch === "\r" && text[i + 1] === "\n") {
      endRecord();
      i += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      endRecord();
      i++;
      continue;
    }
    field += ch;
    i++;
  }
  if (inQuotes) throw new SourceConnectorError("MALFORMED_FILE", "Comilla sin cerrar en el archivo CSV");
  if (field !== "" || record.length > 0) endRecord();

  const [headerRecord, ...dataRecords] = records;
  if (!headerRecord) throw new SourceConnectorError("MALFORMED_FILE", "El archivo CSV no tiene cabecera");
  const header = headerRecord.map((h) => h.trim());
  if (header.some((h) => h === "")) throw new SourceConnectorError("INVALID_HEADER", "Hay columnas sin nombre en la cabecera");
  if (new Set(header).size !== header.length) throw new SourceConnectorError("INVALID_HEADER", "Hay columnas repetidas en la cabecera");
  return { header, records: dataRecords };
}
