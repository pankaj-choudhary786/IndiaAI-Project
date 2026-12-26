const express = require('express');
const commerceApp = require('./api/server');
const { app: genieApp } = require('./agent/server');
const { app: mcpApp } = require('./mcp');

const app = express();

app.use(genieApp);
app.use(commerceApp);
app.use((req, res, next) => {
  if (req.path === '/mcp') return mcpApp(req, res, next);
  next();
});
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

module.exports = app;
