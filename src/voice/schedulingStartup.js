"use strict";
const {createSchedulingRegistry}=require("./schedulingRegistry");
let registry;
function initializeScheduling(entries=[]){
 if(registry)throw Error("SCHEDULING_ALREADY_INITIALIZED");
 registry=createSchedulingRegistry(entries);
 return registry;
}
function getScheduling(){
 if(!registry)throw Error("SCHEDULING_NOT_INITIALIZED");
 return registry;
}
module.exports=Object.freeze({initializeScheduling,getScheduling});
