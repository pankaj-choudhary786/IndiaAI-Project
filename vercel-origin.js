function getDeploymentOrigin(env = process.env) {
  const hostname = env.VERCEL_ENV === 'production'
    ? env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL
    : env.VERCEL_URL;

  return hostname ? `https://${hostname}` : null;
}

module.exports = { getDeploymentOrigin };
