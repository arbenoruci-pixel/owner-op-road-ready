import assert from 'node:assert/strict';

// Exercise the same step for practice and for a synthetic live assignment.
export async function verifyPhotoControls(panel) {
  const symbols=[];
  for (const kind of ['cargo','seal']) {
    const group=panel.locator('[data-photo-kind="'+kind+'"]');
    const symbol=group.locator('svg[data-photo-icon="'+kind+'"]');
    await symbol.waitFor();
    symbols.push(await symbol.innerHTML());
    const camera=group.getByRole('button',{name:'Add '+kind+' photo',exact:true});
    const gallery=group.getByRole('button',{name:'Choose '+kind+' photos',exact:true});
    for (const [control,label] of [[camera,'Take Photo'],[gallery,'Import Photo']]) {
      assert.equal((await control.textContent()).trim(),label);
      const box=await control.boundingBox();
      assert.ok(box && box.height>=44 && box.width>=44,kind+' '+label+' is a touch-sized target.');
    }
    const colors=await Promise.all([camera,gallery].map(control=>control.evaluate(el=>getComputedStyle(el).backgroundColor)));
    assert.notEqual(colors[0],colors[1],'Give capture and import distinct colors.');
  }
  assert.notEqual(symbols[0],symbols[1],'Cargo and seal need distinctive icons.');
}
