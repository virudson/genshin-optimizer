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
  Paper,
  Typography,
} from '@mui/material'
import type { ReactNode } from 'react'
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
      label={changed ? 'Edited since last sync' : 'Same as last sync'}
      size="small"
      variant={changed ? 'filled' : 'outlined'}
      color={changed ? 'info' : 'default'}
    />
  )
}

function formatDate(ts: number | string) {
  return new Date(ts).toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function SourceCard({
  icon,
  title,
  size,
  changed,
  detail,
  action,
  onUse,
  disabled,
}: {
  icon: ReactNode
  title: string
  size: number
  changed: boolean | null
  detail: string
  action: string
  onUse: () => void
  disabled: boolean
}) {
  return (
    <Paper
      variant="outlined"
      sx={(theme) => ({
        p: 2,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: 1,
        bgcolor: theme.palette.neutral700.main,
        borderColor: theme.palette.neutral500.main,
      })}
    >
      <Box
        sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%' }}
      >
        {icon}
        <Typography
          variant="subtitle1"
          sx={{ fontWeight: 'bold', flexGrow: 1 }}
        >
          {title}
        </Typography>
        <Typography variant="body2" color="text.secondary" noWrap>
          {formatSize(size)}
        </Typography>
      </Box>
      <ChangeChip changed={changed} />
      <Typography variant="body2" color="text.secondary">
        {detail}
      </Typography>
      <Button fullWidth onClick={onUse} disabled={disabled} sx={{ mt: 0.5 }}>
        {action}
      </Button>
    </Paper>
  )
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

        <SourceCard
          icon={<CloudIcon fontSize="small" />}
          title="Google Drive"
          size={data.driveInfo.size}
          changed={data.driveChanged}
          detail={
            data.driveUnusable
              ? 'This file is corrupted or too large and cannot be restored.'
              : `Last activity: ${formatDate(data.driveUpdateTime)}`
          }
          action="Use Google Drive data"
          onUse={onUseDrive}
          disabled={busy || data.driveUnusable}
        />
        <SourceCard
          icon={<ComputerIcon fontSize="small" />}
          title="This browser"
          size={data.localSize}
          changed={data.localChanged}
          detail={`Last activity: ${formatDate(data.localLastEdit)}`}
          action="Use this browser's data"
          onUse={onUseLocal}
          disabled={busy}
        />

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
