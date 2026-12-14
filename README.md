# Ajr

Ajr (Arabic for wage, or due reward) helps migrant workers in Dubai report late or missing pay anonymously. When 5 or more workers at one company report late pay for the same month, an alarm goes off, an anonymous alert for MOHRE is written, and the employer sees it in their portal.

- `index.html`: the worker app (12 languages)
- `business/`: the employer and partner portal, with sign-in
- `ajr-data.js`: shared live data (Supabase), with an offline fallback in the browser
- `config.js`: Supabase project address and its public (publishable) key
- `setup/schema.sql`: database tables and security rules

Built by Satvik, Joshua and Sarah at the Young Entrepreneurs' Bootcamp 2026, BITS Pilani Dubai Campus.
