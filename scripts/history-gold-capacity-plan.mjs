// Offline capacity decision for the Gold M1 import. Never changes database limits.
import {projectCapacity} from './history-step03-preflight.mjs';
export function planGoldCapacity({existingDatabaseBytes,legacyRows,verifiedDiskBytes,verifiedFreeBytes,backupRestored=false,sourceApproved=false,sharedWriterGuardVerified=false}={}){
 for(const [k,v] of Object.entries({existingDatabaseBytes,legacyRows}))if(!Number.isSafeInteger(v)||v<0)throw Error('Invalid '+k);
 for(const v of [verifiedDiskBytes,verifiedFreeBytes])if(v!==undefined&&(!Number.isSafeInteger(v)||v<0))throw Error('Invalid disk evidence');
 if(verifiedDiskBytes!==undefined&&verifiedFreeBytes!==undefined&&verifiedFreeBytes>verifiedDiskBytes)throw Error('Inconsistent disk evidence');
 const rows=8021808,estimate=projectCapacity(rows,existingDatabaseBytes);
 const minimumTotalRows=rows+legacyRows;
 const additionalWorkingBytes=estimate.planningDiskBytes-existingDatabaseBytes;
 const blockers=[];
 if(!Number.isSafeInteger(verifiedDiskBytes)||!Number.isSafeInteger(verifiedFreeBytes))blockers.push('actual-disk-unverified');
 else if(verifiedDiskBytes<estimate.planningDiskBytes||verifiedFreeBytes<additionalWorkingBytes)blockers.push('insufficient-disk');
 if(backupRestored!==true)blockers.push('backup-restore-unverified');
 if(sourceApproved!==true)blockers.push('source-rights-unverified');
 if(sharedWriterGuardVerified!==true)blockers.push('shared-writer-admission-unverified');
 return {strategy:'M1-only with bounded cached rollups',minimumTotalRows,estimate,additionalWorkingBytes,blockers,readyForReview:blockers.length===0,productionActivation:false};
}
