/** "PDF", "DOC", "IMG" ... from the stored name, so a long list is easy to scan. */
export function fileTypeLabel(path: string) {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "pdf") return "PDF";
  if (["doc", "docx", "pages", "rtf", "txt"].includes(extension)) return "DOC";
  if (["xls", "xlsx", "csv", "numbers"].includes(extension)) return "XLS";
  if (["ppt", "pptx", "key"].includes(extension)) return "PPT";
  if (["jpg", "jpeg", "png", "gif", "webp", "heic"].includes(extension)) return "IMG";
  return "FILE";
}
