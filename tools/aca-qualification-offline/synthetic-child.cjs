'use strict';
const {target,roles}=require('./qualification.cjs');
const mode=process.argv[2];
if(mode==='hang'){setInterval(()=>{},1000);}else if(mode==='fail'){process.exitCode=2;}else if(mode==='oversize'){process.stdout.write('x'.repeat(70000));}else{const r={database:target.database,sessionUser:target.owner,currentUser:target.owner,readOnly:true,ssl:true,clientVerified:true,roles:roles.map(name=>({name,login:false,super:false,createRole:false,createDb:false,replication:false,bypassRls:false}))};if(mode==='extra')r.password='SYNTHETIC_SENTINEL';process.stdout.write(JSON.stringify(r));}
