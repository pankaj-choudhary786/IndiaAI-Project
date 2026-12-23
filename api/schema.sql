-- Database Schema for Twiggy Commerce
-- Uses Postgres arrays for strict allergen/diet filtering

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    diet_type VARCHAR(20) NOT NULL, -- 'veg', 'jain', 'eggetarian', 'nonveg'
    allergens TEXT[],
    default_budget INT NOT NULL,
    city VARCHAR(50) NOT NULL
);

CREATE TABLE restaurants (
    id VARCHAR(10) PRIMARY KEY, -- R001
    name VARCHAR(255) NOT NULL,
    city VARCHAR(50),
    cuisine VARCHAR(50),
    is_open BOOLEAN DEFAULT true,
    lat FLOAT,
    lng FLOAT
);

CREATE TABLE dishes (
    id VARCHAR(10) PRIMARY KEY, -- D0001
    restaurant_id VARCHAR(10) REFERENCES restaurants(id),
    name VARCHAR(255) NOT NULL,
    veg_type VARCHAR(20),
    jain_friendly BOOLEAN,
    price INT,
    allergens TEXT[]
);

CREATE TABLE cart_items (
    user_id UUID REFERENCES users(id),
    dish_id VARCHAR(10) REFERENCES dishes(id),
    quantity INT NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id),
    status VARCHAR(20) DEFAULT 'PLACED', -- PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED, CANCELLED, PREVIEW
    total_amount INT,
    confirmation_id VARCHAR(50),
    restaurant_id VARCHAR(10) REFERENCES restaurants(id),
    items JSONB, -- Store order items snapshot
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
