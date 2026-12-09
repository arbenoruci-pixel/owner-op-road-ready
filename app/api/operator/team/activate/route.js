import {companyActivationHandler} from '../../../../../lib/rr-lease/company-activation-api.js';
import {portalProject,portalPublicKey} from '../../../../../lib/rr-lease/portal-project.js';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const POST=companyActivationHandler({url:portalProject,key:portalPublicKey});
