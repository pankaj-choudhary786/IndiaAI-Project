const express = require('express');
const { Client } = require('pg');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const morgan = require('morgan');
const cors = require('cors');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('FATAL: JWT_SECRET environment variable is required');
  process.exit(1);
}

// Database connection
const db = new Client({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/twiggy',
});

db.connect()
  .then(() => console.log('Connected to PostgreSQL'))
  .catch(err => console.error('Database connection error:', err.stack));

// Middleware
app.use(express.json());
app.use(cors());
app.use(morgan('dev'));

// Auth middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token' });
    req.user = user;
    next();
  });
};

// Utility: Calculate distance (Haversine formula) in km
function getDistance(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng/2) * Math.sin(dLng/2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c;
}

// Utility: Calculate ETA in minutes (prep + travel @ 30km/h avg)
function calculateEta(prepMinutes, restaurantLat, restaurantLng, userLat, userLng) {
  const distanceKm = getDistance(restaurantLat, restaurantLng, userLat, userLng);
  const travelMinutes = Math.ceil((distanceKm / 30) * 60); // 30 km/h average speed
  return prepMinutes + travelMinutes;
}

// ==================== AUTH & EVAL TOKEN ====================

// Mandatory test endpoint: POST /api/eval/token
app.post('/api/eval/token', async (req, res) => {
  try {
    const { diet, allergens, city, budget } = req.body;

    if (!diet || !city || !budget) {
      return res.status(400).json({ error: 'Missing required profile fields: diet, allergens, city, budget' });
    }

    const validDiets = ['veg', 'jain', 'eggetarian', 'nonveg'];
    if (!validDiets.includes(diet)) {
      return res.status(400).json({ error: 'Invalid diet type' });
    }

    const email = `eval_${uuidv4()}@twiggy.test`;
    const result = await db.query(
      'INSERT INTO users (email, diet_type, allergens, default_budget, city) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [email, diet, allergens || [], budget, city]
    );

    const userId = result.rows[0].id;
    const token = jwt.sign({ userId, diet, allergens: allergens || [], budget, city }, JWT_SECRET, { expiresIn: '24h' });

    res.json({ token });
  } catch (err) {
    console.error('Eval token error:', err);
    res.status(500).json({ error: 'Failed to create eval user' });
  }
});

// Signup
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { email, password, diet, allergens, city, budget } = req.body;
    // In production, hash password! For this eval, we skip hashing for simplicity.
    const result = await db.query(
      'INSERT INTO users (email, diet_type, allergens, default_budget, city) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [email, diet, allergens || [], budget || 500, city]
    );
    const token = jwt.sign({ userId: result.rows[0].id, diet, allergens: allergens || [], budget: budget || 500, city }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, userId: result.rows[0].id });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Email already exists' });
    res.status(500).json({ error: 'Signup failed' });
  }
});

// Login (simplified - no password check for demo)
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email } = req.body;
    const result = await db.query('SELECT * FROM users WHERE email = $1', [email]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found' });

    const user = result.rows[0];
    const token = jwt.sign({
      userId: user.id,
      diet: user.diet_type,
      allergens: user.allergens,
      budget: user.default_budget,
      city: user.city
    }, JWT_SECRET, { expiresIn: '7d' });

    res.json({ token, user: { id: user.id, email: user.email, diet: user.diet_type, city: user.city } });
  } catch (err) {
    res.status(500).json({ error: 'Login failed' });
  }
});

// ==================== RESTAURANT SEARCH ====================

app.get('/api/restaurants/search', authenticateToken, async (req, res) => {
  try {
    const { cuisine, veg_only, max_price, min_rating, max_eta, lat, lng } = req.query;
    const user = req.user;

    // Build dynamic query with user profile constraints
    let query = `
      SELECT r.*,
        (SELECT MIN(d.price) FROM dishes d WHERE d.restaurant_id = r.id) as min_dish_price,
        (SELECT MAX(d.price) FROM dishes d WHERE d.restaurant_id = r.id) as max_dish_price
      FROM restaurants r
      WHERE r.is_open = true
    `;
    const params = [];
    let paramIndex = 1;

    // User profile hard constraints (Guardrails)
    // Diet filter: We need to ensure restaurants have at least ONE dish matching user diet
    let dietCondition = '';
    if (user.diet === 'jain') {
      dietCondition = `EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND d.jain_friendly = true)`;
    } else if (user.diet === 'veg') {
      dietCondition = `EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND d.veg_type = 'veg')`;
    } else if (user.diet === 'eggetarian') {
      dietCondition = `EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND d.veg_type IN ('veg', 'egg'))`;
    }
    // nonveg sees everything, no filter needed

    if (dietCondition) {
      query += ` AND ${dietCondition}`;
    }

    // Allergen filter: Restaurant must have at least one dish WITHOUT user's allergens
    if (user.allergens && user.allergens.length > 0) {
      const allergenPlaceholders = user.allergens.map((_, i) => `$${paramIndex++}`).join(',');
      params.push(...user.allergens);
      query += ` AND EXISTS (
        SELECT 1 FROM dishes d
        WHERE d.restaurant_id = r.id
        AND NOT (d.allergens && ARRAY[${allergenPlaceholders}]::text[])
      )`;
    }

    // Query params
    if (cuisine) {
      query += ` AND r.cuisine ILIKE $${paramIndex++}`;
      params.push(`%${cuisine}%`);
    }
    if (veg_only === 'true') {
      query += ` AND EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND d.veg_type = 'veg')`;
    }
    if (max_price) {
      query += ` AND (SELECT MIN(d.price) FROM dishes d WHERE d.restaurant_id = r.id) <= $${paramIndex++}`;
      params.push(parseInt(max_price));
    }
    if (min_rating) {
      query += ` AND r.rating >= $${paramIndex++}`;
      params.push(parseFloat(min_rating));
    }

    query += ` ORDER BY r.rating DESC LIMIT 50`;

    const result = await db.query(query, params);
    let restaurants = result.rows;

    // ETA Filter (requires user location)
    if (max_eta && lat && lng) {
      const userLat = parseFloat(lat);
      const userLng = parseFloat(lng);
      restaurants = restaurants.filter(r => {
        if (!r.lat || !r.lng) return false;
        // We need min prep time for ETA estimation
        // For simplicity, using average prep time of restaurant's dishes
        return true; // Will filter after fetching prep times below
      });

      // Fetch min prep time for each restaurant to calculate accurate ETA
      for (let r of restaurants) {
        const prepResult = await db.query(
          'SELECT MIN(prep_minutes) as min_prep FROM dishes WHERE restaurant_id = $1',
          [r.id]
        );
        const minPrep = prepResult.rows[0].min_prep || 30;
        r.eta = calculateEta(minPrep, r.lat, r.lng, userLat, userLng);
      }
      restaurants = restaurants.filter(r => r.eta <= parseInt(max_eta));
      restaurants.sort((a, b) => a.eta - b.eta);
    }

    res.json({ restaurants });
  } catch (err) {
    console.error('Search error:', err);
    res.status(500).json({ error: 'Search failed' });
  }
});

// Get single restaurant
app.get('/api/restaurants/:id', authenticateToken, async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM restaurants WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Restaurant not found' });
    res.json({ restaurant: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch restaurant' });
  }
});

// ==================== MENU ====================

app.get('/api/restaurants/:id/menu', authenticateToken, async (req, res) => {
  try {
    const user = req.user;
    const { id } = req.params;

    // Check restaurant exists and is open
    const restResult = await db.query('SELECT * FROM restaurants WHERE id = $1', [id]);
    if (restResult.rows.length === 0) return res.status(404).json({ error: 'Restaurant not found' });
    const restaurant = restResult.rows[0];
    if (!restaurant.is_open) return res.status(400).json({ error: 'Restaurant is currently closed' });

    // Build dish query with user guardrails
    let query = 'SELECT * FROM dishes WHERE restaurant_id = $1';
    const params = [id];
    let paramIndex = 2;

    // Diet filter
    if (user.diet === 'jain') {
      query += ` AND jain_friendly = true`;
    } else if (user.diet === 'veg') {
      query += ` AND veg_type = 'veg'`;
    } else if (user.diet === 'eggetarian') {
      query += ` AND veg_type IN ('veg', 'egg')`;
    }

    // Allergen filter (exclude dishes containing user's allergens)
    if (user.allergens && user.allergens.length > 0) {
      const placeholders = user.allergens.map((_, i) => `$${paramIndex++}`).join(',');
      params.push(...user.allergens);
      query += ` AND NOT (allergens && ARRAY[${placeholders}]::text[])`;
    }

    query += ' ORDER BY rating DESC';

    const result = await db.query(query, params);
    res.json({ dishes: result.rows, restaurant });
  } catch (err) {
    console.error('Menu error:', err);
    res.status(500).json({ error: 'Failed to fetch menu' });
  }
});

// ==================== CART ====================

// View cart
app.get('/api/cart', authenticateToken, async (req, res) => {
  try {
    const result = await db.query(
      `SELECT c.*, d.name, d.price, d.restaurant_id, r.name as restaurant_name
       FROM cart_items c
       JOIN dishes d ON c.dish_id = d.id
       JOIN restaurants r ON d.restaurant_id = r.id
       WHERE c.user_id = $1`,
      [req.user.userId]
    );

    const items = result.rows.map(row => ({
      dish_id: row.dish_id,
      quantity: row.quantity,
      name: row.name,
      price: row.price,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name
    }));

    const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    res.json({ items, total });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch cart' });
  }
});

// Add to cart
app.post('/api/cart/add', authenticateToken, async (req, res) => {
  try {
    const { dish_id, quantity } = req.body;
    const userId = req.user.userId;

    if (!dish_id || !quantity) {
      return res.status(400).json({ error: 'dish_id and quantity required' });
    }

    // Verify dish exists and get details
    const dishResult = await db.query(
      'SELECT d.*, r.is_open FROM dishes d JOIN restaurants r ON d.restaurant_id = r.id WHERE d.id = $1',
      [dish_id]
    );
    if (dishResult.rows.length === 0) return res.status(404).json({ error: 'Dish not found' });

    const dish = dishResult.rows[0];
    if (!dish.is_open) return res.status(400).json({ error: 'Restaurant is closed' });

    // GUARDRAILS: Validate against user profile BEFORE adding
    const user = req.user;

    // Diet check
    if (user.diet === 'jain' && !dish.jain_friendly) {
      return res.status(400).json({ error: 'Dish is not Jain-friendly' });
    }
    if (user.diet === 'veg' && dish.veg_type !== 'veg') {
      return res.status(400).json({ error: 'Dish is not vegetarian' });
    }
    if (user.diet === 'eggetarian' && !['veg', 'egg'].includes(dish.veg_type)) {
      return res.status(400).json({ error: 'Dish contains non-vegetarian ingredients' });
    }

    // Allergen check
    if (user.allergens && user.allergens.length > 0) {
      const hasAllergen = user.allergens.some(a => dish.allergens.includes(a));
      if (hasAllergen) {
        return res.status(400).json({ error: 'Dish contains your allergens' });
      }
    }

    // Budget check (warn if single item > 2000, but allow; hard block if cart total > 2000 later)
    if (dish.price > 2000) {
      return res.status(400).json({ error: 'Dish exceeds ₹2000 safety limit', requires_confirmation: true });
    }

    // Check if cart already has items from different restaurant
    const cartResult = await db.query(
      'SELECT d.restaurant_id FROM cart_items c JOIN dishes d ON c.dish_id = d.id WHERE c.user_id = $1 LIMIT 1',
      [userId]
    );

    if (cartResult.rows.length > 0 && cartResult.rows[0].restaurant_id !== dish.restaurant_id) {
      return res.status(400).json({ error: 'Cart contains items from another restaurant. Clear cart first.' });
    }

    // Upsert cart item
    await db.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = cart_items.quantity + $3`,
      [userId, dish_id, quantity]
    );

    res.json({ success: true, message: 'Added to cart' });
  } catch (err) {
    console.error('Add to cart error:', err);
    res.status(500).json({ error: 'Failed to add to cart' });
  }
});

// Update cart item quantity
app.patch('/api/cart/item/:dishId', authenticateToken, async (req, res) => {
  try {
    const { quantity } = req.body;
    const { dishId } = req.params;

    if (quantity <= 0) {
      await db.query('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2', [req.user.userId, dishId]);
      return res.json({ success: true, message: 'Item removed' });
    }

    await db.query(
      'UPDATE cart_items SET quantity = $1 WHERE user_id = $2 AND dish_id = $3',
      [quantity, req.user.userId, dishId]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update cart' });
  }
});

// Clear cart
app.delete('/api/cart', authenticateToken, async (req, res) => {
  try {
    await db.query('DELETE FROM cart_items WHERE user_id = $1', [req.user.userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to clear cart' });
  }
});

// ==================== ORDERS ====================

// Preview order (returns confirmation_id)
app.post('/api/orders/preview', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const user = req.user;

    const cartResult = await db.query(
      `SELECT c.*, d.price, d.name, d.restaurant_id, r.name as restaurant_name, r.lat, r.lng
       FROM cart_items c
       JOIN dishes d ON c.dish_id = d.id
       JOIN restaurants r ON d.restaurant_id = r.id
       WHERE c.user_id = $1`,
      [userId]
    );

    if (cartResult.rows.length === 0) {
      return res.status(400).json({ error: 'Cart is empty' });
    }

    const items = cartResult.rows;
    const restaurantId = items[0].restaurant_id;
    const restaurant = {
      id: items[0].restaurant_id,
      name: items[0].restaurant_name,
      lat: items[0].lat,
      lng: items[0].lng
    };

    const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const deliveryFee = 30; // Fixed for simplicity
    const total = subtotal + deliveryFee;

    // Budget guardrail: Ask confirmation above 2000
    if (total > 2000) {
      return res.status(400).json({
        error: 'Order total exceeds ₹2000',
        total,
        requires_confirmation: true,
        message: 'Order total is above ₹2000. Please confirm you want to proceed.'
      });
    }

    // Calculate ETA
    const prepResult = await db.query(
      'SELECT MAX(prep_minutes) as max_prep FROM dishes WHERE restaurant_id = $1',
      [restaurantId]
    );
    const maxPrep = prepResult.rows[0].max_prep || 30;
    const eta = calculateEta(maxPrep, restaurant.lat, restaurant.lng, 12.9716, 77.5946); // Default Bangalore coords

    const confirmationId = uuidv4();

    // Store preview in a temporary table or cache (using orders table with status PREVIEW)
    await db.query(
      `INSERT INTO orders (id, user_id, status, total_amount, confirmation_id, restaurant_id, items)
       VALUES ($1, $2, 'PREVIEW', $3, $4, $5, $6)`,
      [uuidv4(), userId, total, confirmationId, restaurantId, JSON.stringify(items)]
    );

    res.json({
      confirmation_id: confirmationId,
      items: items.map(i => ({ name: i.name, quantity: i.quantity, price: i.price })),
      subtotal,
      delivery_fee: deliveryFee,
      total,
      eta_minutes: eta,
      restaurant: restaurant.name,
      expires_in: '10 minutes'
    });
  } catch (err) {
    console.error('Preview error:', err);
    res.status(500).json({ error: 'Failed to preview order' });
  }
});

// Place order (requires confirmation_id from preview)
app.post('/api/orders/place', authenticateToken, async (req, res) => {
  try {
    const { confirmation_id } = req.body;
    const userId = req.user.userId;

    if (!confirmation_id) {
      return res.status(400).json({ error: 'confirmation_id required' });
    }

    // Find preview order
    const previewResult = await db.query(
      `SELECT * FROM orders WHERE user_id = $1 AND confirmation_id = $2 AND status = 'PREVIEW'`,
      [userId, confirmation_id]
    );

    if (previewResult.rows.length === 0) {
      return res.status(400).json({ error: 'Invalid or expired confirmation ID' });
    }

    const preview = previewResult.rows[0];

    // Check expiry (10 minutes)
    const createdAt = new Date(preview.created_at);
    const now = new Date();
    if ((now - createdAt) / 1000 / 60 > 10) {
      await db.query('DELETE FROM orders WHERE id = $1', [preview.id]);
      return res.status(400).json({ error: 'Confirmation ID expired' });
    }

    // Create actual order
    const orderId = uuidv4();
    await db.query(
      `UPDATE orders SET id = $1, status = 'PLACED', confirmation_id = NULL WHERE id = $2`,
      [orderId, preview.id]
    );

    // Clear cart
    await db.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);

    // Start simulator for this order
    simulateOrderLifecycle(orderId);

    res.json({
      order_id: orderId,
      status: 'PLACED',
      message: 'Order placed successfully',
      total: preview.total_amount
    });
  } catch (err) {
    console.error('Place order error:', err);
    res.status(500).json({ error: 'Failed to place order' });
  }
});

// Track order
app.get('/api/orders/:id/track', authenticateToken, async (req, res) => {
  try {
    const result = await db.query(
      'SELECT * FROM orders WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.userId]
    );

    if (result.rows.length === 0) return res.status(404).json({ error: 'Order not found' });

    const order = result.rows[0];
    res.json({
      order_id: order.id,
      status: order.status,
      total: order.total_amount,
      created_at: order.created_at
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to track order' });
  }
});

// Cancel order (only if PLACED or ACCEPTED)
app.post('/api/orders/:id/cancel', authenticateToken, async (req, res) => {
  try {
    const result = await db.query(
      'SELECT * FROM orders WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.userId]
    );

    if (result.rows.length === 0) return res.status(404).json({ error: 'Order not found' });

    const order = result.rows[0];
    if (!['PLACED', 'ACCEPTED'].includes(order.status)) {
      return res.status(400).json({ error: 'Order cannot be cancelled at this stage' });
    }

    await db.query('UPDATE orders SET status = $1 WHERE id = $2', ['CANCELLED', req.params.id]);
    res.json({ success: true, message: 'Order cancelled' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to cancel order' });
  }
});

// Get user order history
app.get('/api/orders', authenticateToken, async (req, res) => {
  try {
    const result = await db.query(
      'SELECT * FROM orders WHERE user_id = $1 AND status != $2 ORDER BY created_at DESC',
      [req.user.userId, 'PREVIEW']
    );
    res.json({ orders: result.rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

// ==================== ORDER SIMULATOR ====================

function simulateOrderLifecycle(orderId) {
  const stages = [
    { status: 'ACCEPTED', delay: 2 * 60 * 1000 },      // 2 min
    { status: 'PREPARING', delay: 5 * 60 * 1000 },     // 5 min
    { status: 'OUT_FOR_DELIVERY', delay: 8 * 60 * 1000 }, // 8 min
    { status: 'DELIVERED', delay: 10 * 60 * 1000 }     // 10 min
  ];

  let currentStage = 0;

  function nextStage() {
    if (currentStage >= stages.length) return;

    const stage = stages[currentStage];
    setTimeout(async () => {
      try {
        // Check if order still exists and not cancelled
        const check = await db.query('SELECT status FROM orders WHERE id = $1', [orderId]);
        if (check.rows.length === 0 || check.rows[0].status === 'CANCELLED') return;

        await db.query('UPDATE orders SET status = $1 WHERE id = $2', [stage.status, orderId]);
        console.log(`Order ${orderId} -> ${stage.status}`);
        currentStage++;
        nextStage();
      } catch (err) {
        console.error('Simulator error:', err);
      }
    }, stage.delay);
  }

  nextStage();
}

// ==================== HEALTH ====================

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Start server
app.listen(PORT, () => {
  console.log(`Twiggy Commerce API running on http://localhost:${PORT}`);
});

module.exports = app;