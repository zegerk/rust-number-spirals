// Long-running work runs in short slices and continues in a new task, so input and rendering
// can happen in between. Waiting for animation frames instead would tie the work to the
// frame rate, which browsers throttle to about one frame per second in some embedded or
// unfocused views. MessageChannel tasks avoid the 4 ms clamp on nested timers.
const channel = new MessageChannel();
const queue = [];
channel.port1.onmessage = () => queue.shift()();

export function nextTask() {
  return new Promise(resolve => {
    queue.push(resolve);
    channel.port2.postMessage(null);
  });
}
