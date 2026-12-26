function getDistance(lat1, lng1, lat2, lng2) {
  const radiusKm = 6371;
  const latitudeDelta = (lat2 - lat1) * Math.PI / 180;
  const longitudeDelta = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(longitudeDelta / 2) ** 2;
  return radiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function calculateEta(prepMinutes, restaurantLat, restaurantLng, userLat, userLng) {
  const distanceKm = getDistance(restaurantLat, restaurantLng, userLat, userLng);
  return prepMinutes + Math.ceil((distanceKm / 30) * 60);
}

function effectiveOrderLimit(requestedLimit) {
  if (requestedLimit !== undefined && (!Number.isFinite(requestedLimit) || requestedLimit < 1)) {
    return { error: 'max_total must be a positive number' };
  }
  return { limit: requestedLimit };
}

async function invalidateUserPreviews(userId, executor) {
  await executor.query(
    "DELETE FROM orders WHERE user_id = $1 AND status = 'PREVIEW'",
    [userId]
  );
}

module.exports = { calculateEta, effectiveOrderLimit, getDistance, invalidateUserPreviews };
