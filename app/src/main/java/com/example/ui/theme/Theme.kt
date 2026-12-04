package com.example.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp

private val PipTraderDarkColorScheme = darkColorScheme(
    primary = EmeraldPrimary,
    onPrimary = OnEmeraldDark,
    primaryContainer = EmeraldPrimary.copy(alpha = 0.16f),
    onPrimaryContainer = EmeraldBright,
    secondary = IndigoAi,
    onSecondary = TextPrimary,
    secondaryContainer = IndigoAi.copy(alpha = 0.18f),
    onSecondaryContainer = IndigoSoft,
    tertiary = AmberWarn,
    onTertiary = VoidNavy,
    tertiaryContainer = AmberWarn.copy(alpha = 0.16f),
    onTertiaryContainer = AmberWarn,
    error = RoseSell,
    onError = TextPrimary,
    errorContainer = RoseSell.copy(alpha = 0.16f),
    onErrorContainer = RoseSoft,
    background = VoidNavy,
    onBackground = TextPrimary,
    surface = CardSurface,
    onSurface = TextPrimary,
    surfaceVariant = TerminalRecessed,
    onSurfaceVariant = TextSecondary,
    surfaceContainerLowest = VoidNavy,
    surfaceContainerLow = TerminalRecessed,
    surfaceContainer = CardSurface,
    surfaceContainerHigh = NavPillSurface,
    surfaceContainerHighest = ElevatedSurface,
    outline = ActiveBorder,
    outlineVariant = SubtleBorder
)

val PipTraderShapes = Shapes(
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(18.dp),
    large = RoundedCornerShape(24.dp),
    extraLarge = RoundedCornerShape(28.dp)
)

@Composable
fun PipTraderTheme(
    content: @Composable () -> Unit
) {
    MaterialTheme(
        colorScheme = PipTraderDarkColorScheme,
        typography = Typography,
        shapes = PipTraderShapes,
        content = content
    )
}
