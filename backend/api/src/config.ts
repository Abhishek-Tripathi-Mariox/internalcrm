const DEV_SECRET = 'mariox-dev-only-secret-do-not-use-in-production';

export const config = {
  port: Number(process.env.PORT ?? 4000),
  jwtSecret: process.env.JWT_SECRET ?? DEV_SECRET,
  // How long a login lasts. Counted from the login itself, not from the last
  // click: a shift plus the overrun around it, so nobody is signed out in the
  // middle of a working day, and a machine left unattended overnight is not
  // still signed in the next morning.
  tokenTtlSeconds: 60 * 60 * 12,
  cookieName: 'mariox_token',
  corsOrigins: (
    process.env.CORS_ORIGINS ??
    'http://localhost:5176,http://localhost:5174,http://localhost:5175'
  )
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  isProd: process.env.NODE_ENV === 'production',
  isTest: process.env.NODE_ENV === 'test',
  // Secure cookies need HTTPS. COOKIE_SECURE=false lets a production box
  // serve over plain HTTP (e.g. EC2 by IP before TLS is set up).
  cookieSecure:
    process.env.COOKIE_SECURE !== undefined
      ? process.env.COOKIE_SECURE === 'true'
      : process.env.NODE_ENV === 'production',
};

if (config.isProd && config.jwtSecret === DEV_SECRET) {
  throw new Error('JWT_SECRET must be set in production.');
}
