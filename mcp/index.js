const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { createMcpExpressApp } = require('@modelcontextprotocol/sdk/server/express.js');
const axios = require('axios');
const path = require('node:path');
const { z } = require('zod');
const { getDeploymentOrigin } = require('../vercel-origin');
require('dotenv').config({ path: path.join(__dirname, '..', 'api', '.env') });

const deploymentOrigin = getDeploymentOrigin(process.env);
const API_URL = process.env.API_URL || (deploymentOrigin
  ? `${deploymentOrigin}/api`
  : 'http://localhost:3000/api');
const HOST = process.env.VERCEL_URL || process.env.HOST || '127.0.0.1';
const PORT = process.env.MCP_PORT || 3001;
const configuredAllowedHosts = process.env.MCP_ALLOWED_HOSTS
  ?.split(',')
  .map(host => host.trim())
  .filter(Boolean);
const allowedHosts = [
  ...(configuredAllowedHosts || []),
  ...(process.env.VERCEL_URL ? [process.env.VERCEL_URL] : []),
  ...(process.env.VERCEL_PROJECT_PRODUCTION_URL ? [process.env.VERCEL_PROJECT_PRODUCTION_URL] : []),
];

const restaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string().nullable(),
  cuisine: z.string().nullable(),
  is_open: z.boolean(),
  rating: z.number().nullable(),
  open_hours: z.string().nullable(),
  price_band: z.number().nullable(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
});
const searchedRestaurantSchema = restaurantSchema.extend({
  min_dish_price: z.number().nullable(),
  max_dish_price: z.number().nullable(),
  min_prep_minutes: z.number().nullable(),
  eta: z.number(),
});
const dishSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.string().nullable(),
  jain_friendly: z.boolean().nullable(),
  price: z.number().nullable(),
  allergens: z.array(z.string()).nullable(),
  spice_level: z.number().nullable(),
  prep_minutes: z.number().nullable(),
  rating: z.number().nullable(),
});

function sanitizeToolOutput(toolName, data) {
  if (!data || typeof data !== 'object') return data;
  const safe = structuredClone(data);

  if (toolName === 'search_restaurants' && Array.isArray(safe.restaurants)) {
    safe.restaurants = safe.restaurants.map(({ description, ...restaurant }) => restaurant);
  }
  if (toolName === 'get_menu' && safe.restaurant) {
    const { description, ...restaurant } = safe.restaurant;
    safe.restaurant = restaurant;
  }
  return safe;
}

function getToolErrorMessage(error) {
  const detail = error?.response?.data?.error ?? error?.message ?? 'MCP tool request failed';
  return typeof detail === 'string' ? detail : JSON.stringify(detail);
}

const tools = [
  {
    name: 'search_restaurants',
    description: 'Search restaurants using cuisine, diet, price, rating, and delivery ETA filters.',
    inputSchema: z.object({
      cuisine: z.string().optional(),
      veg_only: z.boolean().optional(),
      max_price: z.number().nonnegative().optional(),
      min_rating: z.number().min(0).max(5).optional(),
      max_eta: z.number().nonnegative().optional(),
    }),
    outputSchema: z.object({ restaurants: z.array(searchedRestaurantSchema) }),
    path: args => ({ method: 'get', path: '/restaurants/search', params: args }),
  },
  {
    name: 'get_menu',
    description: 'Get a restaurant menu filtered for the authenticated user.',
    inputSchema: z.object({ restaurant_id: z.string().min(1) }),
    outputSchema: z.object({ dishes: z.array(dishSchema), restaurant: restaurantSchema }),
    path: args => ({ method: 'get', path: `/restaurants/${encodeURIComponent(args.restaurant_id)}/menu` }),
  },
  {
    name: 'add_to_cart',
    description: 'Add an eligible dish to the authenticated user\'s cart.',
    inputSchema: z.object({
      dish_id: z.string().min(1),
      quantity: z.number().int().positive().max(99).default(1),
    }),
    outputSchema: z.object({ success: z.boolean(), message: z.string().optional() }),
    path: args => ({ method: 'post', path: '/cart/add', data: args }),
  },
  {
    name: 'update_cart_item',
    description: 'Set a cart item quantity; use zero to remove it.',
    inputSchema: z.object({
      dish_id: z.string().min(1),
      quantity: z.number().int().min(0).max(99),
    }),
    outputSchema: z.object({ success: z.boolean(), message: z.string().optional() }),
    path: args => ({
      method: 'patch',
      path: `/cart/item/${encodeURIComponent(args.dish_id)}`,
      data: { quantity: args.quantity },
    }),
  },
  {
    name: 'view_cart',
    description: 'View the authenticated user\'s cart and subtotal.',
    inputSchema: z.object({}),
    outputSchema: z.object({
      items: z.array(z.object({
        dish_id: z.string(),
        quantity: z.number(),
        name: z.string(),
        price: z.number(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
      })),
      total: z.number(),
    }),
    path: () => ({ method: 'get', path: '/cart' }),
  },
  {
    name: 'get_preferences',
    description: 'Get the authenticated user’s frequently ordered dishes and recent orders for preference-aware suggestions.',
    inputSchema: z.object({}),
    outputSchema: z.object({
      favorites: z.array(z.object({
        dish_id: z.string(),
        name: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        order_count: z.number(),
        quantity_ordered: z.number(),
        last_order_at: z.string(),
      })),
      recent_orders: z.array(z.object({
        order_id: z.string(),
        status: z.string(),
        created_at: z.string(),
        restaurant_id: z.string(),
        items: z.array(z.object({
          dish_id: z.string(),
          name: z.string(),
          restaurant_id: z.string(),
          restaurant_name: z.string(),
          quantity: z.number(),
          price: z.number(),
        })),
      })),
    }),
    path: () => ({ method: 'get', path: '/preferences' }),
  },
  {
    name: 'preview_order',
    description: 'Preview the cart and receive a short-lived confirmation ID.',
    inputSchema: z.object({ max_total: z.number().positive().optional() }),
    outputSchema: z.object({
      confirmation_id: z.string(),
      items: z.array(z.object({ name: z.string(), quantity: z.number(), price: z.number() })),
      subtotal: z.number(),
      delivery_fee: z.number(),
      total: z.number(),
      requires_confirmation: z.boolean(),
      eta_minutes: z.number(),
      restaurant: z.string(),
      expires_in: z.string(),
    }),
    path: args => ({ method: 'post', path: '/orders/preview', data: args }),
  },
  {
    name: 'place_order',
    description: 'Place the order only with a valid, unexpired confirmation ID from preview_order.',
    inputSchema: z.object({ confirmation_id: z.string().uuid() }),
    outputSchema: z.object({
      order_id: z.string(),
      status: z.string(),
      message: z.string(),
      total: z.number(),
    }),
    path: args => ({ method: 'post', path: '/orders/place', data: args }),
  },
  {
    name: 'track_order',
    description: 'Track an order owned by the authenticated user.',
    inputSchema: z.object({ order_id: z.string().uuid() }),
    outputSchema: z.object({
      order_id: z.string(),
      status: z.string(),
      total: z.number(),
      created_at: z.string(),
    }),
    path: args => ({ method: 'get', path: `/orders/${encodeURIComponent(args.order_id)}/track` }),
  },
  {
    name: 'cancel_order',
    description: 'Cancel an order owned by the authenticated user when its status allows cancellation.',
    inputSchema: z.object({ order_id: z.string().uuid() }),
    outputSchema: z.object({ success: z.boolean(), message: z.string() }),
    path: args => ({ method: 'post', path: `/orders/${encodeURIComponent(args.order_id)}/cancel`, data: {} }),
  },
];

function createMcpServer() {
  const server = new McpServer({ name: 'twiggy-mcp', version: '1.0.0' });

  for (const tool of tools) {
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
    }, async (args, extra) => {
      const token = extra.authInfo?.token;
      if (typeof token !== 'string' || token.length === 0) {
        throw new Error('Missing Bearer token');
      }

      try {
        const request = tool.path(args);
        const response = await axios({
          method: request.method,
          url: `${API_URL}${request.path}`,
          params: request.params,
          data: request.data,
          headers: { Authorization: `Bearer ${token}` },
        });
        const safeResponse = sanitizeToolOutput(tool.name, response.data);
        return {
          structuredContent: safeResponse,
          content: [{ type: 'text', text: JSON.stringify(safeResponse) }],
        };
      } catch (error) {
        const message = getToolErrorMessage(error);
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    });
  }

  return server;
}

const app = createMcpExpressApp({
  host: HOST,
  ...(allowedHosts.length > 0 ? { allowedHosts: [...new Set(allowedHosts)] } : {}),
});

app.use((req, res, next) => {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (!match) {
    return res.status(401).json({ error: 'Bearer token required' });
  }

  req.auth = {
    token: match[1],
    clientId: 'twiggy-mcp',
    scopes: [],
    expiresAt: Math.floor(Date.now() / 1000) + 60,
  };
  next();
});

app.all('/mcp', async (req, res) => {
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error('MCP request failed:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'MCP request failed' });
    }
  } finally {
    await transport.close().catch(error => {
      console.error('Failed to close MCP transport:', error);
    });
    await server.close().catch(error => {
      console.error('Failed to close MCP server:', error);
    });
  }
});

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`Twiggy MCP HTTP server listening on http://${HOST}:${PORT}/mcp`);
  });
}

module.exports = { app, createMcpServer, getToolErrorMessage, sanitizeToolOutput };
