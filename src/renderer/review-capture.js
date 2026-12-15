'use strict';
// A worker has no rendering frame deadline. PNG encoding also finishes when a
// desktop window is covered or minimized immediately after taking a screenshot.
self.onmessage = async ({data:{id,frame}}) => {
  try {
    const canvas = new OffscreenCanvas(frame.width,frame.height);
    canvas.getContext('2d').drawImage(frame,0,0);
    const blob = await canvas.convertToBlob({type:'image/png'});
    self.postMessage({id,data:new FileReaderSync().readAsDataURL(blob)});
  } catch {
    self.postMessage({id,error:true});
  } finally { frame.close(); }
};
