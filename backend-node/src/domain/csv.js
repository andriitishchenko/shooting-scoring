// The separator of the file: a semicolon when the first line has more semicolons
// than commas (Excel in many European languages), else a comma.
export function detectSeparator(text) {
  const first = text.split(/\r?\n/, 1)[0];
  return first.split(";").length > first.split(",").length ? ";" : ",";
}

// Read CSV text into a list of `{ number, fields }`. A field in quotes can hold separators,
// quotes (written twice), and line breaks. A row that has only empty fields is skipped, but
// it counts. Thus `number` is the row number that a spreadsheet program shows.
// A quote that has no end throws an error with `row`, the number of the row.
export function parseCsv(text, separator = ",") {
  const rows = [];
  let number = 1;
  let row = [];
  let field = "";
  let quoted = false;
  let fieldStart = true;
  const endRow = () => {
    const fields = [...row, field];
    if (fields.some((value) => value.trim())) rows.push({ number, fields });
    number++;
    row = [];
    field = "";
    fieldStart = true;
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && fieldStart) {
      quoted = true;
      fieldStart = false;
    } else if (char === separator) {
      row.push(field);
      field = "";
      fieldStart = true;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      endRow();
    } else {
      field += char;
      fieldStart = false;
    }
  }
  if (quoted) throw Object.assign(new Error("A quote has no closing quote"), { row: number });
  endRow();
  return rows;
}
