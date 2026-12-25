const fs = require('node:fs');
const path = require('node:path');

function resolveDatasetDir() {
  const candidates = [
    process.env.DATASET_DIR,
    path.join(__dirname, 'data', 'twiggy_genie_v1'),
    path.join(__dirname, 'data'),
    path.join(__dirname, '..', 'data', 'twiggy_genie_v1'),
    path.join(__dirname, '..', 'data'),
  ].filter(Boolean);

  const datasetDir = candidates.find(candidate =>
    ['restaurants.json', 'dishes.json', 'intents.json']
      .every(file => fs.existsSync(path.join(candidate, file)))
  );
  if (!datasetDir) {
    throw new Error('Twiggy dataset not found. Set DATASET_DIR or place it in data/twiggy_genie_v1.');
  }
  return datasetDir;
}

module.exports = { resolveDatasetDir };
