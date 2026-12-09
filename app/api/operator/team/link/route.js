import {operatorHandler} from '../../../../../lib/rr-lease/operator-api.js';
import {portalProject,portalPublicKey} from '../../../../../lib/rr-lease/portal-project.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = operatorHandler('inviteAdminLink',{url:portalProject,key:portalPublicKey});
