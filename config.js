// ALL SETTINGS LIVE HERE. Edit this file only. Never share/upload it publicly.
module.exports = {
  PORT: 9399,
  MONGO_URI: 'mongodb+srv://develop10405:GuhDUZAKHzcPED4l@cluster0.s1quu.mongodb.net/musicapi?retryWrites=true&w=majority',
  DB_NAME: 'musicapi',
  JWT_SECRET: 'c4f40641cb618008791c1600ff726d72d49223006128993e373f4c3985422f8b',
  ADMIN_PASS: 'sexy',   // password for the admin panel (change this to something strong!)
  ADMIN_PATH: '/nazriya',  // admin panel URL -> yoursite.com/nazriya
  ADMIN_DAYS: 30,          // admin stays logged in this many days (panel opens directly)
  GOOGLE_CLIENT_ID: typeof process !== 'undefined' && process.env.GOOGLE_CLIENT_ID ? process.env.GOOGLE_CLIENT_ID : '1015496474014-686bk9cn7qncie268lhmvsgev41sleco.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: typeof process !== 'undefined' && process.env.GOOGLE_CLIENT_SECRET ? process.env.GOOGLE_CLIENT_SECRET : '',
  SMTP_HOST: '', SMTP_PORT: 465, SMTP_USER: '', SMTP_PASS: '', SMTP_FROM: '', // email OTP SMTP
  DEVELOPER: 'heartfailer',                     // shown in every page footer
  // Logos on the home page ("Works with" strip). Put the image files in /public/logos/
  // and list them here. Empty list = strip hidden.
  // Example: BRANDS: [{ name: 'Platform name', logo: '/logos/platform.svg' }],
  BRANDS: [
    { name: 'Spotify', logo: '/logos/spotify.svg' },
    { name: 'YouTube Music', logo: '/logos/ytmusic.svg' },
    { name: 'Apple Music', logo: '/logos/applemusic.svg' },
    { name: 'SoundCloud', logo: '/logos/soundcloud.svg' },
    { name: 'JioSaavn', logo: '/logos/jiosaavn.svg' },
    { name: 'Telegram Bots', logo: '/logos/telegram.svg' },
    { name: 'Discord Bots', logo: '/logos/discord.svg' },
    { name: 'Instagram', logo: '/logos/instagram.svg' },
    { name: 'Terabox', logo: '/logos/terabox.svg' }
  ],
  // Starting defaults (you can change all of these later from /nazriya > Settings)
  DEFAULTS: {
    upstream: 'https://anniemusicapi.teamgod.online',
    defaultRpm: 30, freeDays: 30,
    freeAudio: 500, freeVideo: 25, freeSearch: 500, freeTerabox: 500, freeIg: 500,
    maintenance: false, off: []
  }
};
