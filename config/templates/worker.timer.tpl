[Unit]
Description=Check the {{name}} search schedule every hour

[Timer]
OnBootSec=1min
OnUnitInactiveSec=60min
AccuracySec=5s
Unit={{servicePrefix}}-worker.service

[Install]
WantedBy=timers.target
