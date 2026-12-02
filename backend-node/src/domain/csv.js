// The separator of the file: a semicolon when the first line has more semicolons
// than commas (Excel in many European languages), else a comma.
export function detectSeparator(text) {
  const first = text.split(/\r?\n/, 1)[0];
  return first.split(";").length > first.split(",").length ? ";" : ",";
}

// Read CSV text into rows of fields. A field in quotes can hold separators, quotes
// (written twice), and line breaks. A row that has only empty text is skipped.
// A quote that has no end throws an error with `row`, the number of the row.
export function parseCsv(text, separator = ",") {
  const rows = [];
  let quoteRow = 0;
  let row = [];
  let field = "";
  let quoted = false;
  let fieldStart = true;
  const endRow = () => {
    if (row.length || field) rows.push([...row, field]);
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
      quoteRow = rows.length + 1;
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
  if (quoted) throw Object.assign(new Error("A quote has no closing quote"), { row: quoteRow });
  endRow();
  return rows;
}
