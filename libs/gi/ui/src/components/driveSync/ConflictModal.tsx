import CloudIcon from '@mui/icons-material/Cloud'
import ComputerIcon from '@mui/icons-material/Computer'
import DownloadIcon from '@mui/icons-material/Download'
import WarningIcon from '@mui/icons-material/Warning'
import WarningAmberIcon from '@mui/icons-material/WarningAmber'
import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogContent,
  Divider,
  Paper,
  Typography,
} from '@mui/material'
import type { ConflictData } from './driveApi'

type Props = {
  open: boolean
  data: ConflictData | null
  onUseDrive: () => void
  onUseLocal: () => void
  onDownloadBackups: () => void
  onCancel: () => void
  busy: boolean
}

function formatSize(bytes: number) {
  return `${(bytes / 1024).toFixed(1)} KB`
}

function ChangeChip({ changed }: { changed: boolean | null }) {
  if (changed === null) return null
  return (
    <Chip
      label={changed ? 'CHANGED' : 'UNCHANGED'}
      size="small"
      color={changed ? 'success' : 'default'}
      sx={{ fontWeight: 'bold', fontSize: '0.7rem' }}
    />
  )
}

function formatDate(ts: number | string) {
  return new Date(ts).toLocaleString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function ConflictModal({
  open,
  data,
  onUseDrive,
  onUseLocal,
  onDownloadBackups,
  onCancel,
  busy,
}: Props) {
  if (!data) return null

  return (
    // No onClose: closing takes an explicit button, not a stray click.
    <Dialog open={open} maxWidth="xs" fullWidth>
      <DialogContent
        sx={(theme) => ({
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
          p: 3,
          bgcolor: theme.palette.neutral800.main,
        })}
      >
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5 }}>
          <WarningAmberIcon
            sx={(theme) => ({
              fontSize: 36,
              color: theme.palette.warning.main,
              flexShrink: 0,
              mt: 0.3,
            })}
          />
          <Typography variant="subtitle1" sx={{ fontWeight: 'bold' }}>
            The data in this browser differs from the backup in Google Drive.
          </Typography>
        </Box>

        {data.sizeRatioWarning && (
          <Box
            sx={(theme) => ({
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              p: 1.5,
              borderRadius: 1,
              bgcolor: theme.palette.warning.dark,
              color: theme.palette.warning.contrastText,
            })}
          >
            <WarningIcon fontSize="small" />
            <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
              Warning: One version is significantly smaller than the other. It
              may be empty or corrupted. Be careful which one you choose.
            </Typography>
          </Box>
        )}

        <Paper
          variant="outlined"
          sx={(theme) => ({
            p: 2,
            bgcolor: theme.palette.neutral700.main,
            borderColor: theme.palette.neutral500.main,
          })}
        >
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
            <CloudIcon fontSize="small" />
            <Typography variant="subtitle1" sx={{ fontWeight: 'bold' }}>
              Google Drive Data — <ChangeChip changed={data.driveChanged} /> —{' '}
              {formatSize(data.driveInfo.size)}
            </Typography>
          </Box>
          <Typography variant="body2" color="text.secondary">
            {data.driveUnusable
              ? 'This file is corrupted or too large and cannot be restored.'
              : `Last activity: ${formatDate(data.driveUpdateTime)}`}
          </Typography>
          <Button
            fullWidth
            color="primary"
            startIcon={<CloudIcon />}
            onClick={onUseDrive}
            disabled={busy || data.driveUnusable}
            sx={{ mt: 1.5 }}
          >
            Use Data From Google Drive
          </Button>
        </Paper>

        <Divider sx={(theme) => ({ color: theme.palette.neutral300.main })}>
          OR
        </Divider>

        <Paper
          variant="outlined"
          sx={(theme) => ({
            p: 2,
            bgcolor: theme.palette.neutral700.main,
            borderColor: theme.palette.neutral500.main,
          })}
        >
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
            <ComputerIcon fontSize="small" />
            <Typography variant="subtitle1" sx={{ fontWeight: 'bold' }}>
              Local Browser Data — <ChangeChip changed={data.localChanged} /> —{' '}
              {formatSize(data.localSize)}
            </Typography>
          </Box>
          <Typography variant="body2" color="text.secondary">
            Last activity: {formatDate(data.localLastEdit)}
          </Typography>
          <Button
            fullWidth
            color="secondary"
            startIcon={<ComputerIcon />}
            onClick={onUseLocal}
            disabled={busy}
            sx={{ mt: 1.5 }}
          >
            Use Local Browser Data
          </Button>
        </Paper>

        <Button
          fullWidth
          variant="text"
          startIcon={<DownloadIcon />}
          onClick={onDownloadBackups}
          disabled={busy}
        >
          Download both backups first
        </Button>
        <Button fullWidth variant="text" onClick={onCancel} disabled={busy}>
          Decide later (nothing is changed)
        </Button>
      </DialogContent>
    </Dialog>
  )
}
