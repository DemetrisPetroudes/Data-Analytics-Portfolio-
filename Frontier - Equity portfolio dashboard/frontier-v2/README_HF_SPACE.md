---
title: Frontier
emoji: 📈
colorFrom: green
colorTo: yellow
sdk: docker
app_port: 7860
pinned: false
short_description: S&P 500 portfolio optimisation, risk and forecasting
---

# Frontier

Portfolio analytics for S&P 500 large caps, built with FastAPI and plain JavaScript.

Prices refresh at 12:30 and 16:15 US Eastern on weekdays and are served from memory. If a
refresh is blocked, the last good data is kept. A cold start loads the snapshot in `data/`.

Source code and documentation: add your GitHub repository link here.
