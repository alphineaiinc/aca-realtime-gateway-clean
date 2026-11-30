"use strict";
const express=require("express");
const path=require("path");
const {adminAuth}=require("../auth/adminAuth");
const router=express.Router();
const ingressRateLimit=require("../security/ingressLimit").ingressLimit({max:30});

const recognizedLimit=require("express-rate-limit").rateLimit({windowMs:60000,limit:30,passOnStoreError:false});
router.use((_req,res,next)=>{res.set("Cache-Control","no-store");next();}, ingressRateLimit, recognizedLimit, adminAuth);
router.get("/", (req,res)=>res.sendFile(path.join(__dirname,"../../public/dashboard/index.html")));
// Raw caller logs and host diagnostics are intentionally not exposed.
router.get("/data", (req,res)=>res.json({entries:[],rawLogsAvailable:false}));
router.get("/brain-status", (req,res)=>res.status(503).json({ok:false,error:"diagnostics_unavailable"}));
module.exports=router;
