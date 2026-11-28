process.stdout.write(
  JSON.stringify({
    allowed: process.env.ALLOWED_VAR ?? 'unset',
    secret: process.env.SECRET_VAR ?? 'unset',
    sandbox: process.env.SEVENRUNS_SANDBOX ?? 'unset',
  }),
);
