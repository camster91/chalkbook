// CSV files arrive as UTF-8 (with or without a byte order mark) or, from Excel on Windows
// ("CSV (Comma delimited)"), as Windows-1252. Strict UTF-8 first; bytes that are not valid UTF-8
// are read as Windows-1252, so "Café" never becomes "Caf�".
export function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes); // drops a BOM by default
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export async function readCsvText(file: Blob): Promise<string> {
  return decodeCsv(new Uint8Array(await file.arrayBuffer()));
}
