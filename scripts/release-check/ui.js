// Operate a Mac app through Accessibility, by the words on screen.
//   ui.js read PROCESS               print every visible text
//   ui.js press PROCESS LABEL [all]  click the first button or checkbox with a label, or all
//   ui.js fill PROCESS ID TEXT ...   type into text fields of a page, by HTML id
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
    const found = [];
    for (const element of walk(process)) {
      if (!['AXButton', 'AXCheckBox'].includes(attempt(() => element.role())) || !labels(element).includes(rest[0])) continue;
      found.push(element);
      if (rest[1] !== 'all') break;
    }
    if (found.length === 0) throw new Error(`${name} shows no "${rest[0]}" button`);
    // Last first: elements are found by position, and a click can change what comes after.
    for (const element of found.reverse()) element.actions.byName('AXPress').perform();
    return `pressed ${rest[0]}`;
  }
  if (command === 'fill') {
    const texts = new Map();
    for (let i = 0; i < rest.length; i += 2) texts.set(rest[i], rest[i + 1]);
    for (const element of walk(process)) {
      if (!['AXTextField', 'AXComboBox'].includes(attempt(() => element.role()))) continue;
      const id = attempt(() => element.attributes.byName('AXDOMIdentifier').value());
      if (!texts.has(id)) continue;
      // Setting the value directly does not reach the page's own code.
      element.focused = true; delay(0.5);
      events.keystroke(texts.get(id)); delay(0.5);
      texts.delete(id);
      if (texts.size === 0) return 'filled';
    }
    throw new Error(`${name} shows no field ${[...texts.keys()].join(', ')}`);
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
