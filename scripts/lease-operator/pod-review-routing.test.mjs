import {test} from 'node:test';
import assert from 'node:assert/strict';
import {podApprovalRpc,canFileSupportingPhoto} from '../../app/operator/podReview.js';
import {invoiceSteps} from '../../app/operator/invoiceSteps.js';
test('office uploads with existing provenance use the office review path',()=>{
  for(const source_kind of ['office_file','owner_upload'])assert.equal(podApprovalRpc({source_kind}),'rr_company_confirm_office_pod');
  assert.equal(podApprovalRpc({source_kind:'driver_upload'}),'rr_company_confirm_pod');
});
test('images remain pending PODs until an explicit office classification',()=>{
  const photo={document_id:'photo',source_kind:'driver_upload',review_status:'PENDING',mime_type:'image/jpeg'};
  assert.ok(canFileSupportingPhoto(photo));
  for(const extra of [{review_status:'APPROVED'},{verified_for_billing:true},{assigned:[1]},{addendum:true},{mime_type:'application/pdf'}])
    assert.equal(canFileSupportingPhoto({...photo,...extra}),false);
  const draft={deliveries:{total:1,covered:[]},notifications:[photo]};
  assert.equal(invoiceSteps(draft,[{kind:'delivery',number:1}]).pending,1);
  const kept=invoiceSteps({...draft,notifications:[{...photo,supporting_photo:true,review_status:'REJECTED'}]},[{kind:'delivery',number:1}]);
  assert.equal(kept.pending,0);assert.equal(kept.verifiedCount,0);
  assert.equal(kept.groups.find(g=>g.supporting).files[0].document_id,'photo');
  assert.equal(kept.groups[0].files.length,0);
});
