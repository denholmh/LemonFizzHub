import SwiftUI

// MARK: - Brand palette
// PLACEHOLDER colours. Swap these six hex values for the real Lemon Fizz
// brand colours and the whole app re-skins.

extension Color {
    init(hex: UInt32) {
        let r = Double((hex >> 16) & 0xFF) / 255.0
        let g = Double((hex >> 8) & 0xFF) / 255.0
        let b = Double(hex & 0xFF) / 255.0
        self.init(red: r, green: g, blue: b)
    }
}

enum Theme {
    /// Primary brand fill (buttons, highlights)
    static let lemon = Color(hex: 0xFFD84D)
    /// Deeper yellow for accents on the lemon fill
    static let zest = Color(hex: 0xF5A800)
    /// Interactive text / links / positive states
    static let leaf = Color(hex: 0x1F7A4D)
    /// Secondary pop colour
    static let fizz = Color(hex: 0xFF7FA5)
    /// Text
    static let ink = Color(hex: 0x23262B)
    /// App background
    static let cream = Color(hex: 0xFFF9E6)
    /// Warnings / gaps
    static let alert = Color(hex: 0xD64545)
}

// MARK: - Reusable pieces

struct LemonButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(Theme.ink)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
            .background(
                Theme.lemon.opacity(configuration.isPressed ? 0.6 : 1.0),
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
            )
    }
}

struct OutlineButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(Theme.ink)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
            .background(
                Color.white.opacity(configuration.isPressed ? 0.6 : 1.0),
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(Theme.ink.opacity(0.2), lineWidth: 1)
            )
    }
}

struct CardModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.white, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .shadow(color: Color.black.opacity(0.05), radius: 8, x: 0, y: 2)
    }
}

extension View {
    func card() -> some View {
        modifier(CardModifier())
    }
}

struct Pill: View {
    let text: String
    var color: Color = Theme.lemon

    var body: some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(color.opacity(0.3), in: Capsule())
    }
}

struct StatTile: View {
    let title: String
    let value: String
    var tint: Color = Theme.ink

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(value)
                .font(.title3.weight(.bold))
                .foregroundStyle(tint)
                .minimumScaleFactor(0.7)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color.white, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .shadow(color: Color.black.opacity(0.05), radius: 6, x: 0, y: 2)
    }
}

struct Avatar: View {
    let initials: String
    var size: CGFloat = 40
    var color: Color = Theme.lemon

    var body: some View {
        Text(initials)
            .font(.system(size: size * 0.38, weight: .bold))
            .foregroundStyle(Theme.ink)
            .frame(width: size, height: size)
            .background(color, in: Circle())
    }
}

struct SectionTitle: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.headline)
            .foregroundStyle(Theme.ink)
    }
}

// MARK: - Formatting helpers

extension Date {
    var startOfDay: Date {
        Calendar.current.startOfDay(for: self)
    }

    func adding(days: Int) -> Date {
        Calendar.current.date(byAdding: .day, value: days, to: self) ?? self
    }

    var isToday: Bool {
        Calendar.current.isDateInToday(self)
    }

    var weekdayNumber: Int {
        Calendar.current.component(.weekday, from: self)
    }

    /// "Sat 5 Dec"
    var dayLabel: String {
        if isToday { return "Today" }
        return formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated))
    }

    var weekdayShort: String {
        formatted(.dateTime.weekday(.abbreviated))
    }

    var dayNumber: String {
        formatted(.dateTime.day())
    }

    var timeLabel: String {
        formatted(date: .omitted, time: .shortened)
    }

    var stampLabel: String {
        if isToday { return timeLabel }
        return formatted(.dateTime.day().month(.abbreviated))
    }
}

func hourLabel(_ hour: Int) -> String {
    let suffix = hour >= 12 ? "pm" : "am"
    let value = hour % 12 == 0 ? 12 : hour % 12
    return "\(value)\(suffix)"
}
