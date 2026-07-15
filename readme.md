# F1 Telemetry Viewer

An interactive web application for visualizing and comparing Formula 1 telemetry data. The application provides an intuitive interface for exploring race telemetry, allowing users to compare laps and analyze driver performance through synchronized graphs and track visualization.

## Features

- Interactive telemetry visualizations
- Compare multiple laps
- Speed, throttle, brake, RPM, gear, and DRS analysis
- Synchronized graphs with shared cursor
- Interactive track map with vehicle position
- Zoom and pan functionality
- Responsive interface
- Fast client-side performance

## Built With

- HTML5
- CSS3
- JavaScript (ES6)
- Plotly.js
- GitHub Pages

## Running the Project

Clone the repository:

```bash
git clone https://github.com/neilthkkr/f1-telemetry-viewer.git
cd f1-telemetry-viewer
```

Run a local web server:

```bash
python -m http.server
```

Then open:

```
http://localhost:8000
```

Alternatively, you can open `index.html` directly in your browser.

## How to Use

1. Launch the application.
2. Select a telemetry dataset.
3. Choose one or more laps for comparison.
4. Hover over any graph to inspect telemetry values.
5. Zoom into sections of the lap for more detailed analysis.
6. Use the synchronized graphs to correlate telemetry channels throughout the lap.

## Purpose

This project was developed to demonstrate how modern web technologies can be used to visualize motorsport telemetry in an accessible and interactive way. It combines data visualization, user interface design, and engineering concepts into a lightweight application suitable for educational and analytical purposes.

## Future Improvements

- Sector-by-sector comparison
- Delta time visualization
- Additional telemetry channels
- Live telemetry support
- Export graphs as images
- Mobile interface improvements
- Custom telemetry uploads

## Live Demo

https://neilthkkr.github.io/f1-telemetry-viewer/

## Author

Neil Thakkar
