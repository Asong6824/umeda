# Magpie UI attribution

The Umeda provider connection overview adapts Magpie's routing-stage composition,
node styling and SVG wire geometry from:

- `internal/gui/assets/plugins/routing/client.js` (`routingPage`, `drawWires`,
  `curve`, `fromHub`, `fromSub`)
- `internal/gui/assets/plugins/routing/routing.css` (`rt-stage`, `rt-node`,
  `rt-wires`, branch rows and narrow-window layout)

Upstream: <https://github.com/yetone/magpie>, MIT licensed.
The adaptation uses React, Umeda's existing configuration projection and Cindy's
semantic theme tokens. It does not include Magpie's gateway, trace collector,
request replay or credential handling.

## MIT License

Copyright (c) 2026 yetone

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
