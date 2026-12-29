import '@testing-library/jest-dom/vitest';

// jsdom has no ResizeObserver; provide a no-op so components that observe layout render.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
if (!('ResizeObserver' in globalThis)) {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
}

// Nor an EventSource; one that never delivers is enough to render the whole app.
class EventSourceStub {
  close() {}
}
if (!('EventSource' in globalThis)) {
  (globalThis as unknown as { EventSource: unknown }).EventSource = EventSourceStub;
}

// Nor modal dialogs. Assigned, not spied on, so restoring mocks leaves it in place.
HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
  this.open = true;
};
