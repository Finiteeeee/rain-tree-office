// Opt-in for unreliable local cloud CLI connections; keep certificate checks on.
const https=require('node:https');
https.globalAgent=new https.Agent({keepAlive:false,maxCachedSessions:0,family:4});
