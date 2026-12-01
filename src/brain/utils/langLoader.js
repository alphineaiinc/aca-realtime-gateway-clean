const fs = require("fs");
const path = require("path");

const REG_PATH = path.join(__dirname, "../../../config/languageRegistry.json");

function loadLocal() {
  try {
    const data = JSON.parse(fs.readFileSync(REG_PATH, "utf8"));
    return data.languages || {};
  } catch (e) {
    console.warn("⚠️ Cannot load local registry:", e.message);
    return {};
  }
}

// Startup uses the versioned registry. Provider/network availability is independent.
function loadLanguages() {
  return loadLocal();
}

function registerLanguage(code, name) {
  const local = loadLocal();
  if (!local[code]) {
    local[code] = name || code;
    fs.writeFileSync(REG_PATH, JSON.stringify({ languages: local }, null, 2));
    console.log("🌍 Added new language:", code);
  }
}

module.exports = { loadLanguages, registerLanguage };
