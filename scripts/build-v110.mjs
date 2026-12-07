import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { verifyDotWorkflowLock } from './verify-dot-workflow-lock.mjs';
verifyDotWorkflowLock({phase:'source'});
const path='scripts/build-v109718.mjs';
const original=fs.readFileSync(path,'utf8');
const anchor="run('npx',['next','build']);";
if(original.split(anchor).length!==2)throw new Error('Legacy build anchor changed; refusing an ambiguous build');
const steps=['apply-v110-cloud.mjs','test-owner-op-cloud-v110.mjs','verify-owner-op-cloud-service.mjs','apply-module-isolation-v110.mjs','finalize-signature-persistence-v110.mjs','finalize-signature-ui-v110.mjs','apply-logbook-editor-v110.mjs','finalize-logbook-editor-v110.mjs','apply-compact-editor-v111.mjs','finalize-compact-contrast-v111.mjs','finalize-migration-guard-v1102.mjs','apply-motive-override-v11023.mjs','finalize-quick-chip-accessibility-v11023.mjs','finalize-live-continuity-v11024.mjs','test-migration-guard-v1102.mjs','test-logbook-editor-v110.mjs','test-logbook-followup-v11021.mjs','test-compact-editor-v111.mjs','test-motive-override-v11023.mjs','test-live-continuity-v11024.mjs','finalize-midnight-carry-v11025.mjs','test-midnight-carry-v11025.mjs','finalize-canonical-continuity-v11026b.mjs','test-canonical-continuity-v11026.mjs','finalize-modern-editor-v11027.mjs','finalize-browser-edit-reveal-v11027.mjs','test-modern-editor-v11027.mjs','finalize-wizard-next-toast-v11027.mjs','test-wizard-next-toast-v11027.mjs','finalize-dot-officer-email-v11028.mjs','finalize-dot-officer-email-privacy-v11028.mjs','finalize-dot-officer-eight-day-guard-v11028.mjs','finalize-legacy-browser-layout-v11028.mjs','finalize-live-note-browser-v11028.mjs','test-dot-officer-email-v11028.mjs','finalize-ratecon-one-way-v11029.mjs','test-ratecon-one-way-v11029.mjs','finalize-live-start-edit-v110210.mjs','test-live-start-edit-v110210.mjs','test-module-isolation-v110.mjs','test-day-form-v110.mjs','finalize-duty-graph-continuity-v110212.mjs','test-duty-graph-continuity.mjs','test-rendered-duty-graph.mjs','verify-isolation-locks-v110.mjs'];
steps.push('finalize-live-archive-v1103.mjs','test-live-archive-evidence.mjs','test-live-archive-runtime.mjs','finalize-parts-receipt-reader-v11031c.mjs','finalize-parts-receipt-release-tests-v11031.mjs','test-parts-receipt-reader-v11031.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-status-midnight-carry-v11032.mjs','test-status-midnight-carry-v11032.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-smart-load-identity-v11033.mjs','test-smart-load-identity-v11033.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-live-load-scanner-editor-v11034c.mjs','test-live-load-scanner-editor-v11034.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-live-bol-context-v11035c.mjs','test-live-bol-context-v11035c.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-smart-scanner-v11036.mjs','test-smart-scanner-v11036.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-scanner-load-link-v11037.mjs','test-scanner-load-link-v11037.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-scanner-field-semantics-v11038.mjs','test-scanner-field-semantics-v11038.mjs','test-scanner-load-link-v11037.mjs','test-smart-scanner-v11036.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-smart-scan-routing-v11039.mjs','test-smart-scan-evidence-v11039.mjs','test-smart-scan-routing-v11039.mjs','test-scanner-field-semantics-v11038.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-tql-instructions-v110310.mjs','test-tql-instructions-v110310.mjs','test-smart-scan-routing-v11039.mjs','test-scanner-field-semantics-v11038.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-persistent-guide-v110311.mjs','test-persistent-guide-v110311.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-saved-scan-recovery-v110312.mjs','test-saved-scan-recovery-v110312.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-elapsed-insert-v110313.mjs','test-elapsed-insert-v110313.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-insert-time-v110314.mjs','test-insert-time-v110314.mjs','test-elapsed-insert-v110313.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-paper-log-v110315.mjs','test-paper-log-v110315.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-insert-interaction-v110316.mjs','test-insert-interaction-v110316.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-wizard-midnight-v110317.mjs','test-wizard-midnight-v110317.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-smart-scan-recovery-v110318.mjs','test-smart-scan-recovery-v110318.mjs','test-saved-scan-recovery-v110312.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-midnight-prefix-v110319.mjs','test-midnight-prefix-v110319.mjs','test-status-midnight-carry-v11032.mjs','test-paper-log-v110315.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-invoice-send-v110320.mjs','test-invoice-send-v110320.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-checklist-evidence-v110321.mjs','test-checklist-evidence-v110321.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-load-guide-v110322.mjs','test-load-guide-v110322.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-smart-scan-v110323.mjs','test-smart-scan-v110323.mjs','test-scanner-field-semantics-v11038.mjs','test-scanner-load-link-v11037.mjs','verify-isolation-locks-v110.mjs');
steps.push('test-equipment-materialization-v110324.mjs','finalize-equipment-mode-v110324.mjs','verify-status-equipment-mode-separation.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-mission-load-only-v110325.mjs','test-mission-load-only-v110325.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-load-identity-v110326.mjs','test-load-identity-v110326.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-legacy-contract-originals-v110327.mjs','test-legacy-contract-originals-v110327.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-scanner-workflow-v110328.mjs','test-scanner-workflow-v110328.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-scanner-capture-v110329.mjs','test-scanner-capture-v110329.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-scanner-video-v110330.mjs','test-scanner-video-v110330.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-scanner-quality-v110331.mjs','test-scanner-quality-v110331.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-scanner-tql-v110332.mjs','test-scanner-tql-v110332.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-scanner-flow-v110333.mjs','test-scanner-flow-v110333.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-scanner-identity-v110334.mjs','test-document-identity-v110334.mjs','test-scanner-surface-v110334.mjs','test-scanner-identity-integration-v110334.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-owned-reader-v110335.mjs','test-owned-reader-integration.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-phone-reader-v110336.mjs','test-phone-reader-v110336.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-reader-layout-v110337.mjs','test-reader-layout-v110337.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-reader-packets-v110338.mjs','test-reader-packets-v110338.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-angled-reader-v110339.mjs','test-angled-reader-v110339.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-page-reader-v110340.mjs','test-page-reader-v110340.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-merged-reader-v110341.mjs','test-merged-reader-v110341.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-word-reader-v110342.mjs','test-word-reader-v110342.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-reference-reader-v110343.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-document-access-v110344.mjs','test-document-original-v110344.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-paper-recovery-v110345.mjs','test-paper-quality-v110345.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-reader-identifiers-v110346.mjs','test-reader-identifiers-v110346.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-saved-reread-v110347.mjs','test-saved-reread-v110347.mjs','test-reread-cancellation-v110347.mjs','test-reread-pdf-sources-v110347.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-pdf-reading-v110348.mjs','test-pdf-reading-v110348.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-reading-evidence-v110349.mjs','test-reading-evidence-v110349.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-dot-signature-labels-v110351.mjs','test-dot-signature-labels-v110351.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-route-cleanup-v110352.mjs','test-route-delete-v110350.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-cycle-week-export-v110353.mjs','test-cycle-week-export-v110353.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-editor-graph-v110354.mjs');
steps.push('finalize-editor-grips-v110355.mjs','test-editor-grips-v110355.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-party-recovery-v110357.mjs','test-party-recovery-v110357.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-party-blocks-v110358.mjs','test-party-blocks-v110358.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-party-sources-v110359.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-reader-focus-v110360.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-reader-catalog-v110361.mjs','test-reader-catalog-v110361.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-reader-stops-v110362.mjs','test-reader-catalog-v110361.mjs','test-duty-graph-continuity.mjs','test-editor-grips-v110355.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-native-pdf-evidence-v110363.mjs','test-native-pdf-evidence-v110363.mjs','test-duty-graph-continuity.mjs','test-editor-grips-v110355.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-native-cells-v110364.mjs','test-native-pdf-evidence-v110363.mjs','test-duty-graph-continuity.mjs','test-editor-grips-v110355.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-carry-edit-v110365.mjs','test-carry-edit-v110365.mjs','verify-log-integrity-v1051.mjs','test-duty-graph-continuity.mjs','test-rendered-duty-graph.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-continuous-miles-v110366.mjs','test-continuous-miles-v110366.mjs','test-mileage-day-boundaries.mjs','verify-v10967-mileage-segment-editor.mjs','test-duty-graph-continuity.mjs','test-rendered-duty-graph.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-shipment-carryover-v110367.mjs','test-shipment-carryover-v110367.mjs','test-route-authority-v110352.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-active-shipment-v110368.mjs','test-active-shipment-v110368.mjs','test-shipment-carryover-v110367.mjs','test-route-authority-v110352.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-fullscreen-reader-v110369.mjs','test-fullscreen-reader-v110369.mjs','test-reader-catalog-v110361.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-route-removal-v110370.mjs','test-route-removal-v110370.mjs','test-route-delete-v110350.mjs','test-logbook-load-cleanup-v110352.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-driving-day-v110372.mjs','v110372/test-driving-day.mjs','v110372/test-rendered-driving-day.mjs','test-duty-graph-continuity.mjs','test-rendered-duty-graph.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-reader-evidence-v110373.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-route-day-scope-v110374.mjs','v110374/test-route-day-scope.mjs','test-active-shipment-v110368.mjs','test-shipment-carryover-v110367.mjs','test-route-authority-v110352.mjs','test-route-removal-v110370.mjs','test-logbook-load-cleanup-v110352.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-document-continuity-v110371.mjs','test-document-continuity-v110371.mjs','test-document-continuity-integration-v110375.mjs','v110373/test-original-page-source.mjs','v110374/test-route-day-scope.mjs','v110372/test-driving-day.mjs','v110372/test-rendered-driving-day.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-state-boundaries-v110376.mjs','v110376/test-state-boundaries.mjs','test-document-continuity-integration-v110375.mjs','v110374/test-route-day-scope.mjs','test-active-shipment-v110368.mjs','test-shipment-carryover-v110367.mjs','test-continuous-miles-v110366.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-auth-startup-v110377.mjs','v110377/test-auth-startup.mjs','test-owner-op-cloud-v110.mjs','v110376/test-state-boundaries.mjs','test-document-continuity-integration-v110375.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-unified-duty-v110378.mjs','v110378/test-duty-forms.mjs','v110377/test-auth-startup.mjs','v110376/test-state-boundaries.mjs','v110374/test-route-day-scope.mjs','test-document-continuity-integration-v110375.mjs','test-active-shipment-v110368.mjs','test-shipment-carryover-v110367.mjs','test-duty-graph-continuity.mjs','test-rendered-duty-graph.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-ongoing-on-duty-v110379.mjs','v110379/test-ongoing-on-duty.mjs','v110378/test-duty-forms.mjs','v110378/test-review-regressions.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-on-duty-intervals-v110380.mjs','v110380/test-on-duty-intervals.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-compact-on-duty-v110381.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-bol-quality-v110382.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-bol-recovery-v110383.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-bol-row-evidence-v110384.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-measurement-detail-v110385.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-measurement-consensus-v110386.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-weight-review-flow-v110387.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-ratecon-structure-v110388.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-dot-manual-report-v110389.mjs','verify-dot-roadside-report-v110389.mjs','test-dot-signature-labels-v110351.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-dot-report-integrity-v110390.mjs','verify-dot-report-integrity-v110390.mjs','test-dot-signature-labels-v110351.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-dot-continuity-v110391.mjs','verify-dot-continuity-v110391.mjs','test-dot-signature-labels-v110351.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-receipt-consensus-v110392.mjs','verify-receipt-consensus-v110392.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-bol-source-v110393.mjs','verify-bol-source-v110393.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-bol-form-v110394.mjs','verify-bol-form-v110394.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-document-identity-v110395.mjs','verify-document-identity-v110395.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-document-row-alignment-v110396.mjs','verify-document-row-alignment-v110396.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-document-type-priority-v110397.mjs','verify-document-type-priority-v110397.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-ai-reader-v110398.mjs','reader-ai/test-ai-reader.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-received-stamp-v110399.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-local-reader-v110400.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-cropped-forms-v110401.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-backup-save-v110402.mjs','v110402/backup-export.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-documents-export-v110403.mjs','v110403/audit-package.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-simple-documents-v110404.mjs','v110404/document-browser.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-team-import-v110405.mjs','verify-team-import-v110405.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-rate-route-v110406.mjs','v110406/rate-route.test.mjs','release-rate-route-v110406.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-team-safety-v110407.mjs','v110407/team-safety.test.mjs','v110407/runtime-import.test.mjs','verify-team-import-v110405.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-sleeper-midnight-v110408.mjs','v110408/sleeper-midnight.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-edit-gps-v110409.mjs','v110409/edit-gps.test.mjs','v110408/sleeper-midnight.test.mjs','verify-gps-best-fix-v962.mjs','test-duty-graph-continuity.mjs','test-rendered-duty-graph.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-bol-columns-v110410.mjs','../packages/smart-reader-core/test/bol-columns.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-document-filing-v110411.mjs','v110411/filing.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-load-week-transfer-v110412.mjs','v110412/transfer.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-document-evidence-v110413.mjs','v110413/test.mjs','v110413/billing.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-recovery-review-v110414.mjs','v110414/recovery-review.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-driver-documents-v110415.mjs','v110415/driver-documents.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-document-weeks-v110416.mjs','v110416/document-weeks.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-clear-loads-v110417.mjs','v110417/load-presentation.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-reviewed-load-reference-v110418.mjs','v110418/identity.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-source-copy-filing-v110419.mjs','v110419/source-copies.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-rescanned-bol-v110420.mjs','v110420/bol-filing.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-gps-sign-dot-v110421.mjs','v110421/gps-sign.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-delivery-order-ai-v110422.mjs','v110422/reader.test.mjs','v110422/filing.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-team-freight-v110423.mjs','v110423/team-freight.test.mjs','reader-ai/test-runtime-credentials.mjs','test-route-delete-v110350.mjs','v110407/team-safety.test.mjs','test-duty-graph-continuity.mjs','verify-isolation-locks-v110.mjs');
steps.push('finalize-load-attachment-v110426.mjs','v110426/attachment.test.mjs','v110426/vault.test.mjs','verify-isolation-locks-v110.mjs');
steps.push('reader-foundation/install.mjs','delivery-closeout/install.mjs','build-support/evidence-workspace.mjs','workspace-navigation/install.mjs','reader-foundation/release.mjs','reader-foundation/verify.mjs','delivery-closeout/closeout.test.mjs','workspace-navigation/navigation.test.mjs','workspace-navigation/original.test.mjs');
// The exact legacy installer rerun check must follow its reviewed final-runtime
// compatibility guards, rather than run midway through downstream UI changes.
steps.push('test-support/install-duty-compatibility.mjs','test-support/duty-compatibility.test.mjs','test-support/release-assertions.test.mjs','v110378/test-review-regressions.mjs');
// This regression consumes the completed freight projection installed later in
// the chain. Preserve every assertion and run it on the final runtime.
const finalRouteCheck='v110374/test-route-day-scope.mjs';
if(steps.filter(script=>script===finalRouteCheck).length!==4)throw Error('Expected the four legacy route-day checkpoints');
for(let index=steps.length-1;index>=0;index--)if(steps[index]===finalRouteCheck)steps.splice(index,1);
steps.push(finalRouteCheck);
steps.push('reliability-sync/install.mjs','reliability-sync/scheduler.test.mjs','reliability-sync/snapshot.test.mjs','reliability-sync/deadline.test.mjs','reliability-sync/recordIndexer.test.mjs','reliability-sync/recordRuntime.test.mjs');
steps.push('smart-import/install.mjs','smart-import/core.test.mjs','smart-import/storage.test.mjs','smart-import/runtime.test.mjs');
steps.push('contract-rate/install.mjs','contract-rate/runtime.test.mjs');
steps.push('reliability-sync/profile-release.mjs');
steps.push('hos-rest-review/install.mjs','hos-rest-review/rest-review.test.mjs','hos-rest-review/rendered.test.mjs','hos-rest-review/compatibility.test.mjs','test-support/duty-compatibility.test.mjs','v110378/test-review-regressions.mjs','hos-rest-review/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('date-transfer/install.mjs','date-transfer/core.test.mjs','date-transfer/release.mjs','date-transfer/runtime.test.mjs','verify-isolation-locks-v110.mjs');
steps.push('smart-import/quarterly-release.mjs','smart-import/quarterly.test.mjs','smart-import/runtime.test.mjs','verify-isolation-locks-v110.mjs');
steps.push('import-display/install.mjs','import-display/runtime.test.mjs','import-display/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('pickup-simple/install.mjs','pickup-simple/runtime.test.mjs','test-support/duty-compatibility.test.mjs','v110378/test-review-regressions.mjs','pickup-simple/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('linkage-consistency/install.mjs','linkage-consistency/core.test.mjs');
steps.push('inspection-snapshot/install.mjs','inspection-snapshot/core.test.mjs','inspection-snapshot/edge.test.mjs','inspection-snapshot/client.test.mjs','inspection-snapshot/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('scan-reference-safety/install.mjs','scan-reference-safety/core.test.mjs','scan-reference-safety/runtime.test.mjs','scan-reference-safety/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('shipment-filing/install.mjs','shipment-filing/core.test.mjs','shipment-filing/runtime.test.mjs');
steps.push('device-reconnect/install.mjs','device-reconnect/reconnect.test.mjs','device-reconnect/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('sync-continuity/install.mjs','sync-continuity/runtime.test.mjs','sync-continuity/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('inspection-wizard/install.mjs','inspection-wizard/wizard.test.mjs','inspection-wizard/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('background-sync/install.mjs','background-sync/runtime.test.mjs','background-sync/pacing.test.mjs','background-sync/account.test.mjs','background-sync/release.mjs','sync-continuity/runtime.test.mjs','verify-isolation-locks-v110.mjs');
steps.push('inspection-signed/install.mjs','inspection-signed/core.test.mjs','inspection-signed/client.test.mjs','inspection-signed/rendered.test.mjs','inspection-signed/release.mjs');
steps.push('inspection-package/install.mjs','inspection-package/core.test.mjs','inspection-package/client.test.mjs','inspection-package/rendered.test.mjs','inspection-package/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('inspection-package/confirmation-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('scanner-clear/install.mjs','scanner-clear/core.test.mjs','scanner-clear/ui.test.mjs','scanner-clear/email.test.mjs','scanner-clear/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('../packages/smart-reader-core/test/carrier-label-only.test.mjs','reader-labels-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('current-load-picker/ui.test.mjs','current-load-picker/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('shipment-closeouts/install.mjs','shipment-closeouts/core.test.mjs','shipment-closeouts/client.test.mjs','shipment-closeouts/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('native-pdf-route/release.mjs','../packages/smart-reader-core/test/native-footer.test.mjs','verify-isolation-locks-v110.mjs');
steps.push('native-rate-broker/release.mjs','../packages/smart-reader-core/test/native-rate-broker.test.mjs','verify-isolation-locks-v110.mjs');
steps.push('email-connect/install.mjs','email-connect/server.test.mjs','scanner-clear/email.test.mjs','email-connect/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('hos-midnight/install.mjs','hos-midnight/core.test.mjs','hos-midnight/integration.test.mjs','hos-midnight/legacy-fixture.mjs','verify-split-sleeper-v966.mjs','hos-midnight/ui-install.mjs','hos-midnight/rendered.test.mjs','hos-midnight/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('smart-folders/install.mjs','smart-folders/test-navigation.mjs','test-support/adapt-reader-preview-tests.mjs','smart-folders/core.test.mjs','smart-folders/original.test.mjs','smart-folders/ui.test.mjs','workspace-navigation/original.test.mjs','smart-folders/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('camera-performance/install.mjs','camera-performance/equivalence.test.mjs','v110428/boundary.test.mjs','verify-isolation-locks-v110.mjs');
steps.push('scanner-paper/install.mjs','scanner-paper/core.test.mjs','v110428/boundary.test.mjs','scanner-paper/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('device-handoff/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('smart-folders/filing.test.mjs','smart-folders/filing-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('driver-dashboard/install.mjs','driver-dashboard/core.test.mjs','verify-isolation-locks-v110.mjs','driver-dashboard/release.mjs');
steps.push('retired-scan/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('camera-stability/camera.test.mjs','camera-stability/verify.mjs','verify-isolation-locks-v110.mjs','camera-stability/release.mjs');
steps.push('test-support/adapt-dashboard-tests.mjs');
steps.push('reader-auto/install.mjs','reader-auto/core.test.mjs','reader-auto/server.test.mjs','reader-auto/client.test.mjs','reader-auto/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('recorded-coverage/install.mjs','recorded-coverage/core.test.mjs','recorded-coverage/rendered.test.mjs','inspection-package/core.test.mjs','recorded-coverage/regressions.mjs','recorded-coverage/compatibility.mjs','v110378/test-review-regressions.mjs','recorded-coverage/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('date-transfer/export-install.mjs','date-transfer/rangeRows.test.mjs','date-transfer/export-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('phone-authority/install.mjs','phone-authority/core.test.mjs','phone-authority/runtime.test.mjs','date-transfer/metadata-release.mjs','verify-isolation-locks-v110.mjs');
// Folder UI assertions cover the final user-visible default after document-flow installs.
if(steps.filter(step=>step==='smart-folders/ui.test.mjs').length!==1)throw Error('Expected one folder UI checkpoint');
steps.splice(steps.indexOf('smart-folders/ui.test.mjs'),1);
steps.push('document-flow/install.mjs','document-flow/core.test.mjs','smart-folders/ui.test.mjs','document-flow/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('manual-loads/install.mjs','manual-loads/core.test.mjs','manual-loads/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('logbook-restore/install.mjs','logbook-restore/core.test.mjs','logbook-restore/runtime.test.mjs','logbook-restore/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('live-duty/install.mjs','live-duty/release.mjs');
steps.push('recruiting/server.test.mjs','recruiting/release.mjs');
steps.push('editor-duration/release.mjs');
steps.push('lease-operator/install-apple-metadata.mjs');
steps.push('logbook-handoff/install.mjs','logbook-handoff/regression.test.mjs','logbook-handoff/release.mjs');
steps.push('folder-scan/install.mjs', 'folder-scan/scanner.test.mjs');
steps.push('smart-folders/install-review.mjs', 'smart-folders/review.test.mjs');
steps.push('owner-invoice-ready/install.mjs', 'owner-invoice-ready/core.test.mjs');
steps.push('folder-scan/release.mjs', 'verify-isolation-locks-v110.mjs');
steps.push('scanner-paper/install-roadready.mjs');
steps.push('reader-intake/install.mjs','reader-intake/runtime.test.mjs','reader-auto/receipt.test.mjs',
  '../packages/smart-reader-core/test/document-description.test.mjs','../packages/smart-reader-core/test/packet-boundaries.test.mjs',
  '../packages/smart-reader-core/test/receipt-row-geometry.test.mjs');
steps.push('smart-import/myLoadAuditSource.test.mjs','smart-import/gatewayArchive.test.mjs',
  'smart-import/truckAuditRules.test.mjs','smart-import/truckAuditCandidates.test.mjs',
  'smart-import/truckAuditData.test.mjs','smart-import/quarterDistance.test.mjs',
  'smart-import/officerSimulation.test.mjs','smart-import/officerMileage.test.mjs','smart-import/officerTeamMileage.test.mjs',
  'smart-import/officerGatewayQuarter.test.mjs');
steps.push('duty-continuity/live.mjs','duty-continuity/transitions.mjs','duty-continuity/day.mjs','duty-continuity/insert.mjs',
  'shared-duty/guard-install.mjs','shared-duty/guard.test.mjs',
  'duty-continuity/live.test.mjs','duty-continuity/transitions.test.mjs','duty-continuity/day.test.mjs',
  'duty-continuity/insert.test.mjs','duty-continuity/integration.test.mjs',
  'duty-continuity/reviewLink.mjs','duty-continuity/bulkReview.mjs','duty-continuity/repairHistory.test.mjs',
  'duty-continuity/reviewLink.test.mjs','duty-continuity/bulkReview.test.mjs',
  'duty-continuity/confirmedDelivery.mjs','duty-continuity/delivery.test.mjs',
  'exact-duty/install.mjs','exact-duty/core.test.mjs','verify-isolation-locks-v110.mjs');
steps.push('shared-duty/install-boundary.mjs','shared-duty/ui-install.mjs','shared-duty/boundary.test.mjs',
  'shared-duty/ui.test.mjs','shared-duty/undo.test.mjs','shared-duty/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('log-review-location/install.mjs','log-review-location/regression.test.mjs',
  'log-review-location/recoveryLink.mjs','log-review-location/recoveryLink.test.mjs',
  'log-review-location/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('recovery-ready/install.mjs','recovery-ready/page.mjs',
  'log-review-location/recoveryHandoff.test.mjs','recovery-ready/runtime.test.mjs',
  'recovery-ready/page.test.mjs','recovery-ready/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('recovery-ready/archive-history-install.mjs','recovery-ready/archive-history.test.mjs',
  'recovery-ready/runtime.test.mjs','recovery-ready/sync-link-install.mjs','recovery-ready/sync-link.test.mjs',
  'recovery-ready/archive-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('driver-dashboard/phone-logbook.mjs','driver-dashboard/phone-logbook-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('unsigned-list/install.mjs','unsigned-list/sign-action-install.mjs',
  'unsigned-list/visibleReviews.test.mjs','unsigned-list/worker.test.mjs','unsigned-list/sign-action.test.mjs',
  'unsigned-list/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('officer-review/install.mjs','officer-review/regression.test.mjs',
  'officer-review/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('signed-coverage/install.mjs','signed-coverage/navigation.mjs','signed-coverage/regression.test.mjs',
  'signed-coverage/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('terminal-zone/install.mjs','terminal-zone/ui.mjs','terminal-zone/driverZone.test.mjs',
  'verify-existing-events-not-converted-v9584.mjs','verify-hos-no-device-timezone-v9584.mjs',
  'terminal-zone/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('linked-loads/install.mjs','linked-loads/linkedLoads.test.mjs','lease-operator/legacy-folder-link.test.mjs',
  'linked-loads/release.mjs','verify-isolation-locks-v110.mjs');
steps.push('../packages/smart-reader-core/test/short-form-fields.test.mjs','../packages/smart-reader-core/test/bol-row-measurements.test.mjs',
  'reader-auto/signed-short-form.test.mjs','reader-auto/human-folder.test.mjs',
  'reader-auto/short-form-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('reader-auto/short-form-ocr-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('reader-auto/packet-install.mjs','../packages/smart-reader-core/test/bol-copy.test.mjs','reader-auto/pod-packet.test.mjs',
  'reader-auto/packet-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('../packages/smart-reader-core/test/order-bol.test.mjs','reader-auto/bol-choice.test.mjs','reader-auto/schema-recovery.test.mjs',
  'reader-auto/bol-fallback-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('reader-auto/pod-date-install.mjs','../packages/smart-reader-core/test/lading-number.test.mjs','reader-auto/bol-load.test.mjs','smart-folders/bol-logs.test.mjs',
  'reader-auto/pod-date.test.mjs','reader-auto/pod-date-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/company-today.test.mjs','lease-operator/company-today-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/company-trip-status.test.mjs','lease-operator/invoice-request-mail.test.mjs',
  'lease-operator/company-trip-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/pod-corner-suggestion.test.mjs','lease-operator/company-download-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/company-billing.test.mjs','lease-operator/company-billing-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/company-settlements.test.mjs','lease-operator/company-settlements-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/office-invoices.test.mjs','lease-operator/company-office-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/invoice-steps.test.mjs','lease-operator/company-scan-pages.test.mjs','lease-operator/company-scan-store.test.mjs','lease-operator/company-invoice-packet.test.mjs','lease-operator/company-smart-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/freight-week.test.mjs','lease-operator/weekly-statement.test.mjs','lease-operator/freight-week-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/settlement-send.test.mjs','lease-operator/settlement-send-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/pickup-bol.test.mjs','lease-operator/pickup-attachments-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/pickup-packet-mail.test.mjs','lease-operator/pickup-wizard.test.mjs','lease-operator/pickup-wizard-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/pickup-parts-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/demo-pickup.test.mjs','lease-operator/demo-driver-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/demo-mail.test.mjs','lease-operator/demo-office-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/pickup-gallery-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/training-scan-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/training-pod-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/company-packet-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/missing-rate-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/invoice-button-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/generate-settlement-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/rate-save-status-release.mjs','verify-isolation-locks-v110.mjs');
steps.push('lease-operator/relay-import-release.mjs','verify-isolation-locks-v110.mjs');
const runAnchor="function run(command,args=[]){const result=spawnSync(command,args,{stdio:'inherit',shell:false});";
if(original.split(runAnchor).length!==2)throw new Error('Legacy build runner anchor changed');
const program=original.replace(runAnchor,"function run(command,args=[]){if(args[0])syncLegacyReleaseAssertions(args[0]);const result=spawnSync(command,args,{stdio:'inherit',shell:false});if(result.status!==0)console.error('Build checkpoint failed:',args[0]||command,'status',result.status,'signal',result.signal);")
 .replace(anchor,steps.map(script=>`run(process.execPath,['scripts/${script}']);`).join('\n')+"\nrun(process.execPath,['scripts/test-dot-workflow-lock.mjs']);\nrun(process.execPath,['scripts/verify-dot-workflow-lock.mjs','runtime']);\n"+anchor);
fs.mkdirSync('.release',{recursive:true});fs.writeFileSync('.release/build-v110.generated.mjs',"import {syncLegacyReleaseAssertions} from '../scripts/test-support/sync-release-assertions.mjs';\n"+program);
const result=spawnSync(process.execPath,['.release/build-v110.generated.mjs'],{stdio:'inherit'});
if(result.error)throw result.error;if(result.status!==0)console.error('Materialization process ended:',result.status,result.signal);process.exit(result.status??1);
