// Fills ${VAR} placeholders in the credentials template from environment
// variables, so no password is ever committed to the repo.
const fs = require("fs");
const tpl = fs.readFileSync(process.argv[2], "utf8");
const out = tpl.replace(/\$\{([A-Z0-9_]+)\}/g, (_, name) => {
  if (process.env[name] === undefined) {
    console.error(`Missing environment variable: ${name}`);
    process.exit(1);
  }
  return JSON.stringify(process.env[name]).slice(1, -1);
});
JSON.parse(out); // fail loudly if the result is not valid JSON
process.stdout.write(out);
