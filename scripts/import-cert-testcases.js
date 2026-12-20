const path = require("node:path");
const {
  DEFAULT_XLSX_PATH,
  DEFAULT_JSON_PATH,
  generateSuiteJsonFromExcel,
} = require("../src/certification/services/certCatalogueService");

async function main() {
  const xlsx = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_XLSX_PATH;
  const out = process.argv[3] ? path.resolve(process.argv[3]) : DEFAULT_JSON_PATH;
  const result = await generateSuiteJsonFromExcel(xlsx, out, "1.0.0");
  console.log(
    `Generated ${out}: ${result.totalCount} total (${result.moduleCount} module + ${result.e2eCount} E2E flows)`
  );
}

main().catch((err) => {
  console.error("Failed to import test cases:", err);
  process.exit(1);
});
