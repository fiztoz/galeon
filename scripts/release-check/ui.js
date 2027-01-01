// Operate a Mac app through Accessibility, by the words on screen.
//   ui.js read PROCESS               print every visible text
//   ui.js press PROCESS BUTTON       click a button by its label
//   ui.js drag PROCESS WINDOW X Y X Y  drag between two points in a window
ObjC.import('CoreGraphics');
const events = Application('System Events');

const attempt = (read) => { try { return read(); } catch { return null; } };

function* walk(element) {
  for (const child of attempt(() => element.uiElements()) ?? []) {
    yield child;
    yield* walk(child);
  }
}

function labels(element) {
  return ['name', 'value', 'description']
    .map((key) => attempt(() => element[key]()))
    .filter((text) => typeof text === 'string' && text.trim());
}

function mouse(type, x, y) {
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent($(), type, $.CGPointMake(x, y), 0));
}

function run([command, name, ...rest]) {
  const process = events.processes.byName(name);
  if (command === 'read') {
    return [...new Set([...walk(process)].flatMap(labels))].join('\n');
  }
  if (command === 'press') {
    for (const element of walk(process)) {
      if (attempt(() => element.role()) === 'AXButton' && labels(element).includes(rest[0])) {
        element.actions.byName('AXPress').perform();
        return `pressed ${rest[0]}`;
      }
    }
    throw new Error(`${name} shows no "${rest[0]}" button`);
  }
  if (command === 'drag') {
    const [left, top] = process.windows.byName(rest[0]).position();
    const [fromX, fromY, toX, toY] = rest.slice(1).map(Number);
    const at = (part) => [left + fromX + (toX - fromX) * part, top + fromY + (toY - fromY) * part];
    mouse($.kCGEventMouseMoved, ...at(0)); delay(0.5);
    mouse($.kCGEventLeftMouseDown, ...at(0)); delay(0.6);
    for (let step = 1; step <= 60; step++) { mouse($.kCGEventLeftMouseDragged, ...at(step / 60)); delay(0.02); }
    delay(1);
    mouse($.kCGEventLeftMouseUp, ...at(1));
    return `dragged from ${at(0)} to ${at(1)}`;
  }
  throw new Error(`unknown command ${command}`);
}
