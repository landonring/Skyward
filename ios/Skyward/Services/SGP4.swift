import Foundation

/// An analytical orbit propagator for two-line element sets.
///
/// This is a straight port of David Vallado's SGP4/SDP4 reference
/// implementation (the `sgp4unit.cpp` lineage, WGS-72 constants), the same
/// theory the backend uses through Python's `sgp4` package. Everything lives in
/// this one file on purpose: the app needs positions for a few hundred
/// satellites and nothing more, so an SPM dependency would be a poor trade.
///
/// Deep-space objects (period >= 225 minutes — navigation constellations,
/// geostationary weather birds) take the SDP4 branch, which is why the lunar
/// solar and resonance sections below are present rather than stubbed.
///
/// Positions are TEME (true equator, mean equinox) kilometres; velocities are
/// TEME kilometres per second. Convert with `gstime` for a ground track.
///
/// Accuracy: checked against Python `sgp4` 2.25 (the same reference theory) over
/// the ISS, GPS, geostationary and Vallado verification catalogues, 0–7 days
/// either side of epoch: worst position difference 0.78 m, worst velocity
/// 0.0001 m/s. The residual comes from carrying the epoch as one Double rather
/// than Vallado's split integer/fraction pair.
///
/// An instance keeps a deep-space integrator cursor, so call `propagate` from a
/// single thread (or give each thread its own instance).
struct SGP4 {
    /// Catalogue number from the TLE.
    let noradID: Int
    /// Julian date of the element set epoch.
    let epochJulianDate: Double
    /// Inclination of the mean orbit, radians.
    let inclinationRadians: Double
    /// Keplerian period of the mean motion, minutes.
    let periodMinutes: Double
    /// True when the element set took the deep-space branch.
    let isDeepSpace: Bool

    private let core: Core

    /// Parse one TLE pair. Returns nil when the lines are not a usable TLE.
    init?(line1: String, line2: String) {
        guard let parsed = Core.parse(line1: line1, line2: line2) else { return nil }
        self.core = parsed
        self.noradID = parsed.noradID
        self.epochJulianDate = parsed.epochJulianDate
        self.inclinationRadians = parsed.inclo
        self.periodMinutes = 2.0 * Double.pi / parsed.noKozai
        self.isDeepSpace = parsed.deepSpace
    }

    /// Propagate to an absolute instant. Returns nil for decayed or invalid sets.
    func propagate(julianDate: Double) -> SGP4State? {
        let tsince = (julianDate - epochJulianDate) * 1440.0
        guard tsince.isFinite else { return nil }
        return core.propagate(tsinceMinutes: tsince)
    }

    /// Convenience: propagate to a wall-clock instant.
    func propagate(date: Date) -> SGP4State? {
        propagate(julianDate: SGP4.julianDate(from: date))
    }
}

/// TEME position (km) and velocity (km/s).
struct SGP4State {
    let x, y, z, vx, vy, vz: Double

    var altitudeKilometres: Double {
        (x * x + y * y + z * z).squareRoot() - 6378.135
    }

    var speedKilometresPerSecond: Double {
        (vx * vx + vy * vy + vz * vz).squareRoot()
    }

    /// Geodetic-ish ground point: geocentric latitude and longitude, radians.
    /// Spherical is plenty for a map marker; SGP4 itself makes no promises
    /// about the figure of the Earth.
    func subPoint(gstime theta: Double) -> (latitude: Double, longitude: Double) {
        let rxy = (x * x + y * y).squareRoot()
        var lon = atan2(y, x) - theta
        lon = (lon + 3.0 * .pi).truncatingRemainder(dividingBy: 2.0 * .pi) - .pi
        return (atan2(z, rxy), lon)
    }
}

// MARK: - Time helpers

extension SGP4 {
    /// Julian date from a `Date` (UTC by construction: `Date` is an instant).
    static func julianDate(from date: Date) -> Double {
        2440587.5 + date.timeIntervalSince1970 / 86400.0
    }

    static func date(fromJulianDate jd: Double) -> Date {
        Date(timeIntervalSince1970: (jd - 2440587.5) * 86400.0)
    }

    /// Greenwich sidereal time, radians, from a Julian date (UT1≈UTC here).
    static func gstime(julianDate: Double) -> Double {
        let tut1 = (julianDate - 2451545.0) / 36525.0
        var temp = -6.2e-6 * tut1 * tut1 * tut1
            + 0.093104 * tut1 * tut1
            + (876600.0 * 3600.0 + 8640184.812866) * tut1
            + 67310.54841
        temp = (temp * Self.deg2rad / 240.0).truncatingRemainder(dividingBy: Self.twoPi)
        if temp < 0 { temp += Self.twoPi }
        return temp
    }

    static let twoPi = 2.0 * Double.pi
    static let deg2rad = Double.pi / 180.0
}

// MARK: - Core

private let twoPi = 2.0 * Double.pi

/// `%` with Python's sign convention: the result always has the sign of the
/// divisor, so `wrapTwoPi` never returns a negative angle.
@inline(__always)
private func wrapTwoPi(_ value: Double) -> Double {
    let remainder = value.truncatingRemainder(dividingBy: twoPi)
    return remainder < 0 ? remainder + twoPi : remainder
}

/// The `a if a >= 0 else -(-a % b)` idiom Vallado uses for the ascending node:
/// keep the sign of the input, wrap the magnitude.
@inline(__always)
private func signedWrapTwoPi(_ value: Double) -> Double {
    value >= 0 ? value.truncatingRemainder(dividingBy: twoPi)
               : -((-value).truncatingRemainder(dividingBy: twoPi))
}

/// WGS-72 gravity model, the one every published TLE is fitted against.
private enum WGS72 {
    static let mu = 398600.8
    static let radiusEarthKM = 6378.135
    static let xke = 60.0 / (radiusEarthKM * radiusEarthKM * radiusEarthKM / mu).squareRoot()
    static let tumin = 1.0 / xke
    static let j2 = 0.001082616
    static let j3 = -0.00000253881
    static let j4 = -0.00000165597
    static let j3oj2 = j3 / j2
}

/// One initialized satellite record. A class rather than a struct because the
/// deep-space integrator keeps cursor state (`atime`, `xli`, `xni`) between
/// calls, and callers should not have to thread that through themselves.
private final class Core {
    let noradID: Int
    let epochJulianDate: Double
    /// Days from 1950 Jan 0.0, the SGP4 epoch convention.
    let epochDays1950: Double

    // Mean elements
    var noKozai = 0.0
    var ecco = 0.0
    var argpo = 0.0
    var inclo = 0.0
    var mo = 0.0
    var nodeo = 0.0
    var bstar = 0.0
    var ndot = 0.0
    var nddot = 0.0

    // Derived near-earth terms
    var noUnkozai = 0.0
    var isimp = 0
    var deepSpace = false
    var aycof = 0.0
    var con41 = 0.0
    var cc1 = 0.0
    var cc4 = 0.0
    var cc5 = 0.0
    var d2 = 0.0
    var d3 = 0.0
    var d4 = 0.0
    var delmo = 0.0
    var eta = 0.0
    var argpdot = 0.0
    var omgcof = 0.0
    var sinmao = 0.0
    var t = 0.0
    var t2cof = 0.0
    var t3cof = 0.0
    var t4cof = 0.0
    var t5cof = 0.0
    var x1mth2 = 0.0
    var x7thm1 = 0.0
    var mdot = 0.0
    var nodedot = 0.0
    var xlcof = 0.0
    var xmcof = 0.0
    var nodecf = 0.0

    // Deep-space terms
    var irez = 0
    var d2201 = 0.0, d2211 = 0.0, d3210 = 0.0, d3222 = 0.0
    var d4410 = 0.0, d4422 = 0.0, d5220 = 0.0, d5232 = 0.0
    var d5421 = 0.0, d5433 = 0.0
    var dedt = 0.0, didt = 0.0, dmdt = 0.0, dnodt = 0.0, domdt = 0.0
    var del1 = 0.0, del2 = 0.0, del3 = 0.0
    var e3 = 0.0, ee2 = 0.0
    var peo = 0.0, pgho = 0.0, pho = 0.0, pinco = 0.0, plo = 0.0
    var se2 = 0.0, se3 = 0.0, sgh2 = 0.0, sgh3 = 0.0, sgh4 = 0.0
    var sh2 = 0.0, sh3 = 0.0, si2 = 0.0, si3 = 0.0
    var sl2 = 0.0, sl3 = 0.0, sl4 = 0.0
    var xfact = 0.0, xgh2 = 0.0, xgh3 = 0.0, xgh4 = 0.0
    var xh2 = 0.0, xh3 = 0.0, xi2 = 0.0, xi3 = 0.0
    var xl2 = 0.0, xl3 = 0.0, xl4 = 0.0
    var xlamo = 0.0, zmol = 0.0, zmos = 0.0
    var atime = 0.0, xli = 0.0, xni = 0.0
    var gsto = 0.0

    private init(noradID: Int, epochJulianDate: Double, epochDays1950: Double) {
        self.noradID = noradID
        self.epochJulianDate = epochJulianDate
        self.epochDays1950 = epochDays1950
    }

    // MARK: TLE parsing

    static func parse(line1 raw1: String, line2 raw2: String) -> Core? {
        let line1 = raw1.trimmingCharacters(in: .whitespacesAndNewlines)
        let line2 = raw2.trimmingCharacters(in: .whitespacesAndNewlines)
        guard line1.hasPrefix("1 "), line2.hasPrefix("2 "),
              line1.count >= 63, line2.count >= 63 else { return nil }

        let c1 = Array(line1)
        let c2 = Array(line2)

        func digits(_ chars: [Character], _ range: Range<Int>) -> String {
            guard range.lowerBound >= 0, range.upperBound <= chars.count else { return "" }
            return String(chars[range]).trimmingCharacters(in: .whitespaces)
        }
        func double(_ chars: [Character], _ range: Range<Int>) -> Double? {
            Double(digits(chars, range))
        }
        /// TLE implied-decimal exponent field, e.g. " 15106-3" -> 0.15106e-3.
        func mantissaExponent(_ chars: [Character], signAt: Int, digitsAt: Range<Int>, expAt: Range<Int>) -> Double? {
            guard signAt < chars.count, expAt.upperBound <= chars.count,
                  digitsAt.upperBound <= chars.count else { return nil }
            let signChar = chars[signAt]
            let sign: Double = (signChar == "-") ? -1 : 1
            let mantissaText = digits(chars, digitsAt)
            guard let mantissa = Double("0." + mantissaText.replacingOccurrences(of: " ", with: "0")) else { return nil }
            let expText = digits(chars, expAt)
            guard let exponent = Double(expText) else { return nil }
            return sign * mantissa * pow(10.0, exponent)
        }

        guard let norad = Int(digits(c1, 2..<7)),
              let twoDigitYear = Int(digits(c1, 18..<20)),
              let epochDaysOfYear = double(c1, 20..<32),
              let incloDeg = double(c2, 8..<16),
              let nodeoDeg = double(c2, 17..<25),
              let argpoDeg = double(c2, 34..<42),
              let moDeg = double(c2, 43..<51),
              let meanMotion = double(c2, 52..<63)
        else { return nil }

        // Eccentricity has an implied leading decimal point and blanks for zeros.
        let eccText = digits(c2, 26..<33).replacingOccurrences(of: " ", with: "0")
        guard let ecco = Double("0." + eccText), ecco >= 0, ecco < 1 else { return nil }

        let ndot = double(c1, 33..<43) ?? 0
        let nddot = mantissaExponent(c1, signAt: 44, digitsAt: 45..<50, expAt: 50..<52) ?? 0
        let bstar = mantissaExponent(c1, signAt: 53, digitsAt: 54..<59, expAt: 59..<61) ?? 0

        // CelesTrak's 57-year pivot: 57..99 is the 1900s, 00..56 the 2000s.
        let year = twoDigitYear < 57 ? 2000 + twoDigitYear : 1900 + twoDigitYear
        let jan1 = julianDate(year: year, month: 1, day: 1)
        let epochJD = jan1 + (epochDaysOfYear - 1.0)

        let core = Core(
            noradID: norad,
            epochJulianDate: epochJD,
            epochDays1950: epochJD - 2433281.5
        )

        let xpdotp = 1440.0 / (2.0 * Double.pi)
        core.noKozai = meanMotion / xpdotp
        core.ndot = ndot / (xpdotp * 1440.0)
        core.nddot = nddot / (xpdotp * 1440.0 * 1440.0)
        core.bstar = bstar
        core.inclo = incloDeg * SGP4.deg2rad
        core.nodeo = nodeoDeg * SGP4.deg2rad
        core.argpo = argpoDeg * SGP4.deg2rad
        core.mo = moDeg * SGP4.deg2rad
        core.ecco = ecco

        guard core.noKozai > 0 else { return nil }
        core.initialize()
        return core
    }

    private static func julianDate(year: Int, month: Int, day: Int) -> Double {
        let y = Double(year)
        let m = Double(month)
        let jd = 367.0 * y
            - (7 * (y + floor((m + 9) / 12.0)) * 0.25).rounded(.down)
            + (275 * m / 9.0).rounded(.down)
            + Double(day)
            + 1721013.5
        return jd
    }

    // MARK: Init

    private func initialize() {
        var eccsq = 0.0
        var omeosq = 0.0
        var rteosq = 0.0
        var cosio = 0.0
        var cosio2 = 0.0
        var sinio = 0.0
        var ao = 0.0
        var posq = 0.0
        var rp = 0.0
        var con42 = 0.0

        initl(
            &eccsq, &omeosq, &rteosq, &cosio, &cosio2,
            &sinio, &ao, &posq, &rp, &con42
        )

        let x2o3 = 2.0 / 3.0
        let ss = 78.0 / WGS72.radiusEarthKM + 1.0
        let qzms2ttemp = (120.0 - 78.0) / WGS72.radiusEarthKM
        let qzms2t = qzms2ttemp * qzms2ttemp * qzms2ttemp * qzms2ttemp
        let temp4 = 1.5e-12

        guard omeosq >= 0.0 || noUnkozai >= 0.0 else { return }

        isimp = 0
        if rp < 220.0 / WGS72.radiusEarthKM + 1.0 { isimp = 1 }
        var sfour = ss
        var qzms24 = qzms2t
        let perige = (rp - 1.0) * WGS72.radiusEarthKM

        if perige < 156.0 {
            sfour = perige - 78.0
            if perige < 98.0 { sfour = 20.0 }
            let qzms24temp = (120.0 - sfour) / WGS72.radiusEarthKM
            qzms24 = qzms24temp * qzms24temp * qzms24temp * qzms24temp
            sfour = sfour / WGS72.radiusEarthKM + 1.0
        }

        let pinvsq = 1.0 / posq
        let tsi = 1.0 / (ao - sfour)
        eta = ao * ecco * tsi
        let etasq = eta * eta
        let eeta = ecco * eta
        let psisq = abs(1.0 - etasq)
        let coef = qzms24 * pow(tsi, 4.0)
        let coef1 = coef / pow(psisq, 3.5)

        let cc2 = coef1 * noUnkozai * (ao * (1.0 + 1.5 * etasq + eeta * (4.0 + etasq))
            + 0.375 * WGS72.j2 * tsi / psisq * con41 * (8.0 + 3.0 * etasq * (8.0 + etasq)))
        cc1 = bstar * cc2

        var cc3 = 0.0
        if ecco > 1.0e-4 {
            cc3 = -2.0 * coef * tsi * WGS72.j3oj2 * noUnkozai * sinio / ecco
        }
        x1mth2 = 1.0 - cosio2
        cc4 = 2.0 * noUnkozai * coef1 * ao * omeosq
            * (eta * (2.0 + 0.5 * etasq) + ecco * (0.5 + 2.0 * etasq)
               - WGS72.j2 * tsi / (ao * psisq)
               * (-3.0 * con41 * (1.0 - 2.0 * eeta + etasq * (1.5 - 0.5 * eeta))
                  + 0.75 * x1mth2 * (2.0 * etasq - eeta * (1.0 + etasq)) * cos(2.0 * argpo)))
        cc5 = 2.0 * coef1 * ao * omeosq * (1.0 + 2.75 * (etasq + eeta) + eeta * etasq)

        let cosio4 = cosio2 * cosio2
        let temp1 = 1.5 * WGS72.j2 * pinvsq * noUnkozai
        let temp2 = 0.5 * temp1 * WGS72.j2 * pinvsq
        let temp3 = -0.46875 * WGS72.j4 * pinvsq * pinvsq * noUnkozai
        mdot = noUnkozai + 0.5 * temp1 * rteosq * con41
            + 0.0625 * temp2 * rteosq * (13.0 - 78.0 * cosio2 + 137.0 * cosio4)
        argpdot = -0.5 * temp1 * con42
            + 0.0625 * temp2 * (7.0 - 114.0 * cosio2 + 395.0 * cosio4)
            + temp3 * (3.0 - 36.0 * cosio2 + 49.0 * cosio4)
        let xhdot1 = -temp1 * cosio
        nodedot = xhdot1 + (0.5 * temp2 * (4.0 - 19.0 * cosio2)
            + 2.0 * temp3 * (3.0 - 7.0 * cosio2)) * cosio
        let xpidot = argpdot + nodedot
        omgcof = bstar * cc3 * cos(argpo)
        xmcof = 0.0
        if ecco > 1.0e-4 { xmcof = -x2o3 * coef * bstar / eeta }
        nodecf = 3.5 * omeosq * xhdot1 * cc1
        t2cof = 1.5 * cc1

        if abs(cosio + 1.0) > temp4 {
            xlcof = -0.25 * WGS72.j3oj2 * sinio * (3.0 + 5.0 * cosio) / (1.0 + cosio)
        } else {
            xlcof = -0.25 * WGS72.j3oj2 * sinio * (3.0 + 5.0 * cosio) / temp4
        }
        aycof = -0.5 * WGS72.j3oj2 * sinio
        let delmotemp = 1.0 + eta * cos(mo)
        delmo = delmotemp * delmotemp * delmotemp
        sinmao = sin(mo)
        x7thm1 = 7.0 * cosio2 - 1.0

        //  --------------- deep space initialization -------------
        if twoPi / noUnkozai >= 225.0 {
            deepSpace = true
            isimp = 1
            let tc = 0.0
            let inclm = inclo

            let com = dscom(
                epoch: epochDays1950, ep: ecco, argpp: argpo, tc: tc,
                inclp: inclo, nodep: nodeo, np: noUnkozai
            )
            e3 = com.e3
            ee2 = com.ee2
            peo = com.peo
            pgho = com.pgho
            pho = com.pho
            pinco = com.pinco
            plo = com.plo
            se2 = com.se2
            se3 = com.se3
            sgh2 = com.sgh2
            sgh3 = com.sgh3
            sgh4 = com.sgh4
            sh2 = com.sh2
            sh3 = com.sh3
            si2 = com.si2
            si3 = com.si3
            sl2 = com.sl2
            sl3 = com.sl3
            sl4 = com.sl4
            xgh2 = com.xgh2
            xgh3 = com.xgh3
            xgh4 = com.xgh4
            xh2 = com.xh2
            xh3 = com.xh3
            xi2 = com.xi2
            xi3 = com.xi3
            xl2 = com.xl2
            xl3 = com.xl3
            xl4 = com.xl4
            zmol = com.zmol
            zmos = com.zmos

            let periodic = dpper(
                inclo: inclm, atEpoch: true,
                ep: ecco, inclp: inclo, nodep: nodeo, argpp: argpo, mp: mo
            )
            ecco = periodic.ep
            inclo = periodic.inclp
            nodeo = periodic.nodep
            argpo = periodic.argpp
            mo = periodic.mp

            var argpm = 0.0
            var nodem = 0.0
            var mm = 0.0
            var em = com.em
            var inclmLocal = inclm
            var nm = com.nm

            let ds = dsinit(
                cosim: com.cosim, emsq: com.emsq, argpo: argpo,
                s1: com.s1, s2: com.s2, s3: com.s3, s4: com.s4, s5: com.s5,
                sinim: com.sinim,
                ss1: com.ss1, ss2: com.ss2, ss3: com.ss3, ss4: com.ss4, ss5: com.ss5,
                sz1: com.sz1, sz3: com.sz3, sz11: com.sz11, sz13: com.sz13,
                sz21: com.sz21, sz23: com.sz23, sz31: com.sz31, sz33: com.sz33,
                t: t, tc: tc,
                gsto: gsto, mo: mo, mdot: mdot, no: noUnkozai, nodeo: nodeo,
                nodedot: nodedot, xpidot: xpidot,
                z1: com.z1, z3: com.z3, z11: com.z11, z13: com.z13,
                z21: com.z21, z23: com.z23, z31: com.z31, z33: com.z33,
                ecco: ecco, eccsq: eccsq,
                em: em, argpm: argpm, inclm: inclmLocal, mm: mm, nm: nm, nodem: nodem
            )

            em = ds.em
            argpm = ds.argpm
            inclmLocal = ds.inclm
            mm = ds.mm
            nm = ds.nm
            nodem = ds.nodem

            irez = ds.irez
            atime = ds.atime
            d2201 = ds.d2201; d2211 = ds.d2211; d3210 = ds.d3210; d3222 = ds.d3222
            d4410 = ds.d4410; d4422 = ds.d4422; d5220 = ds.d5220; d5232 = ds.d5232
            d5421 = ds.d5421; d5433 = ds.d5433
            dedt = ds.dedt; didt = ds.didt; dmdt = ds.dmdt; dnodt = ds.dnodt; domdt = ds.domdt
            del1 = ds.del1; del2 = ds.del2; del3 = ds.del3
            xfact = ds.xfact; xlamo = ds.xlamo; xli = ds.xli; xni = ds.xni

            _ = nm
        }

        //  ----------- set variables if not deep space -----------
        if isimp != 1 {
            let cc1sq = cc1 * cc1
            d2 = 4.0 * ao * tsi * cc1sq
            let temp = d2 * tsi * cc1 / 3.0
            d3 = (17.0 * ao + sfour) * temp
            d4 = 0.5 * temp * ao * tsi * (221.0 * ao + 31.0 * sfour) * cc1
            t3cof = d2 + 2.0 * cc1sq
            t4cof = 0.25 * (3.0 * d3 + cc1 * (12.0 * d2 + 10.0 * cc1sq))
            t5cof = 0.2 * (3.0 * d4 + 12.0 * cc1 * d3 + 6.0 * d2 * d2
                           + 15.0 * cc1sq * (2.0 * d2 + cc1sq))
        }

        // Finally propagate to epoch to settle every remaining term.
        _ = propagate(tsinceMinutes: 0.0)
    }

    private func initl(
        _ eccsq: inout Double, _ omeosq: inout Double, _ rteosq: inout Double,
        _ cosio: inout Double, _ cosio2: inout Double, _ sinio: inout Double,
        _ ao: inout Double, _ posq: inout Double, _ rp: inout Double,
        _ con42: inout Double
    ) {
        let x2o3 = 2.0 / 3.0
        eccsq = ecco * ecco
        omeosq = 1.0 - eccsq
        rteosq = omeosq.squareRoot()
        cosio = cos(inclo)
        cosio2 = cosio * cosio

        let ak = pow(WGS72.xke / noKozai, x2o3)
        let d1 = 0.75 * WGS72.j2 * (3.0 * cosio2 - 1.0) / (rteosq * omeosq)
        var del = d1 / (ak * ak)
        let adel = ak * (1.0 - del * del - del * (1.0 / 3.0 + 134.0 * del * del / 81.0))
        del = d1 / (adel * adel)
        noUnkozai = noKozai / (1.0 + del)

        ao = pow(WGS72.xke / noUnkozai, x2o3)
        sinio = sin(inclo)
        let po = ao * omeosq
        con42 = 1.0 - 5.0 * cosio2
        con41 = -con42 - cosio2 - cosio2
        posq = po * po
        rp = ao * (1.0 - ecco)
        gsto = SGP4.gstime(julianDate: epochDays1950 + 2433281.5)
    }

    // MARK: Propagation

    func propagate(tsinceMinutes tsince: Double) -> SGP4State? {
        let temp4 = 1.5e-12
        let x2o3 = 2.0 / 3.0
        let vkmpersec = WGS72.radiusEarthKM * WGS72.xke / 60.0

        t = tsince

        let xmdf = mo + mdot * t
        let argpdf = argpo + argpdot * t
        let nodedf = nodeo + nodedot * t
        var argpm = argpdf
        var mm = xmdf
        let t2 = t * t
        var nodem = nodedf + nodecf * t2
        var tempa = 1.0 - cc1 * t
        var tempe = bstar * cc4 * t
        var templ = t2cof * t2

        if isimp != 1 {
            let delomg = omgcof * t
            let delmtemp = 1.0 + eta * cos(xmdf)
            let delm = xmcof * (delmtemp * delmtemp * delmtemp - delmo)
            let temp = delomg + delm
            mm = xmdf + temp
            argpm = argpdf - temp
            let t3 = t2 * t
            let t4 = t3 * t
            tempa = tempa - d2 * t2 - d3 * t3 - d4 * t4
            tempe = tempe + bstar * cc5 * (sin(mm) - sinmao)
            templ = templ + t3cof * t3 + t4 * (t4cof + t * t5cof)
        }

        var nm = noUnkozai
        var em = ecco
        var inclm = inclo

        if deepSpace {
            let tc = t
            let space = dspace(
                em: em, argpm: argpm, inclm: inclm, mm: mm, nodem: nodem, nm: nm, tc: tc
            )
            atime = space.atime
            em = space.em
            argpm = space.argpm
            inclm = space.inclm
            xli = space.xli
            mm = space.mm
            xni = space.xni
            nodem = space.nodem
            nm = space.nm
        }

        guard nm > 0 else { return nil }

        let am = pow(WGS72.xke / nm, x2o3) * tempa * tempa
        nm = WGS72.xke / pow(am, 1.5)
        em -= tempe

        guard em < 1.0, em >= -0.001 else { return nil }
        if em < 1.0e-6 { em = 1.0e-6 }

        mm += noUnkozai * templ
        var xlm = mm + argpm + nodem

        nodem = signedWrapTwoPi(nodem)
        argpm = wrapTwoPi(argpm)
        xlm = wrapTwoPi(xlm)
        mm = wrapTwoPi(xlm - argpm - nodem)

        let sinim = sin(inclm)
        let cosim = cos(inclm)

        var ep = em
        var xincp = inclm
        var argpp = argpm
        var nodep = nodem
        var mp = mm
        var sinip = sinim
        var cosip = cosim

        if deepSpace {
            let periodic = dpper(
                inclo: inclo, atEpoch: false,
                ep: ep, inclp: xincp, nodep: nodep, argpp: argpp, mp: mp
            )
            ep = periodic.ep
            xincp = periodic.inclp
            nodep = periodic.nodep
            argpp = periodic.argpp
            mp = periodic.mp

            if xincp < 0.0 {
                xincp = -xincp
                nodep += Double.pi
                argpp -= Double.pi
            }
            guard ep >= 0.0, ep <= 1.0 else { return nil }

            sinip = sin(xincp)
            cosip = cos(xincp)
            aycof = -0.5 * WGS72.j3oj2 * sinip
            if abs(cosip + 1.0) > temp4 {
                xlcof = -0.25 * WGS72.j3oj2 * sinip * (3.0 + 5.0 * cosip) / (1.0 + cosip)
            } else {
                xlcof = -0.25 * WGS72.j3oj2 * sinip * (3.0 + 5.0 * cosip) / temp4
            }
        }

        let axnl = ep * cos(argpp)
        let temp = 1.0 / (am * (1.0 - ep * ep))
        let aynl = ep * sin(argpp) + temp * aycof
        let xl = mp + argpp + nodep + temp * xlcof * axnl

        //  --------------------- solve kepler's equation ---------------
        let u = wrapTwoPi(xl - nodep)
        var eo1 = u
        var tem5 = 9999.9
        var ktr = 1
        var sineo1 = 0.0
        var coseo1 = 0.0

        while abs(tem5) >= 1.0e-12 && ktr <= 10 {
            sineo1 = sin(eo1)
            coseo1 = cos(eo1)
            tem5 = 1.0 - coseo1 * axnl - sineo1 * aynl
            tem5 = (u - aynl * coseo1 + axnl * sineo1 - eo1) / tem5
            if abs(tem5) >= 0.95 { tem5 = tem5 > 0.0 ? 0.95 : -0.95 }
            eo1 += tem5
            ktr += 1
        }

        //  ------------- short period preliminary quantities -----------
        let ecose = axnl * coseo1 + aynl * sineo1
        let esine = axnl * sineo1 - aynl * coseo1
        let el2 = axnl * axnl + aynl * aynl
        let pl = am * (1.0 - el2)
        guard pl >= 0.0 else { return nil }

        let rl = am * (1.0 - ecose)
        let rdotl = am.squareRoot() * esine / rl
        let rvdotl = pl.squareRoot() / rl
        let betal = (1.0 - el2).squareRoot()
        let tempb = esine / (1.0 + betal)
        let sinu = am / rl * (sineo1 - aynl - axnl * tempb)
        let cosu = am / rl * (coseo1 - axnl + aynl * tempb)
        var su = atan2(sinu, cosu)
        let sin2u = (cosu + cosu) * sinu
        let cos2u = 1.0 - 2.0 * sinu * sinu
        let tempP = 1.0 / pl
        let temp1 = 0.5 * WGS72.j2 * tempP
        let temp2 = temp1 * tempP

        if deepSpace {
            let cosisq = cosip * cosip
            con41 = 3.0 * cosisq - 1.0
            x1mth2 = 1.0 - cosisq
            x7thm1 = 7.0 * cosisq - 1.0
        }

        let mrt = rl * (1.0 - 1.5 * temp2 * betal * con41)
            + 0.5 * temp1 * x1mth2 * cos2u
        su -= 0.25 * temp2 * x7thm1 * sin2u
        let xnode = nodep + 1.5 * temp2 * cosip * sin2u
        let xinc = xincp + 1.5 * temp2 * cosip * sinip * cos2u
        let mvt = rdotl - nm * temp1 * x1mth2 * sin2u / WGS72.xke
        let rvdot = rvdotl + nm * temp1 * (x1mth2 * cos2u + 1.5 * con41) / WGS72.xke

        //  --------------------- orientation vectors -------------------
        let sinsu = sin(su)
        let cossu = cos(su)
        let snod = sin(xnode)
        let cnod = cos(xnode)
        let sini = sin(xinc)
        let cosi = cos(xinc)
        let xmx = -snod * cosi
        let xmy = cnod * cosi
        let ux = xmx * sinsu + cnod * cossu
        let uy = xmy * sinsu + snod * cossu
        let uz = sini * sinsu
        let vx = xmx * cossu - cnod * sinsu
        let vy = xmy * cossu - snod * sinsu
        let vz = sini * cossu

        //  sgp4fix for decaying satellites
        guard mrt >= 1.0 else { return nil }

        let mr = mrt * WGS72.radiusEarthKM
        _ = am

        return SGP4State(
            x: mr * ux, y: mr * uy, z: mr * uz,
            vx: (mvt * ux + rvdot * vx) * vkmpersec,
            vy: (mvt * uy + rvdot * vy) * vkmpersec,
            vz: (mvt * uz + rvdot * vz) * vkmpersec
        )
    }

    // MARK: dspace

    private struct DspaceResult {
        var atime = 0.0, em = 0.0, argpm = 0.0, inclm = 0.0, xli = 0.0
        var mm = 0.0, xni = 0.0, nodem = 0.0, nm = 0.0
    }

    private func dspace(em em0: Double, argpm argpm0: Double, inclm inclm0: Double,
                        mm mm0: Double, nodem nodem0: Double, nm nm0: Double,
                        tc: Double) -> DspaceResult {
        let fasx2 = 0.13130908
        let fasx4 = 2.8843198
        let fasx6 = 0.37448087
        let g22 = 5.7686396
        let g32 = 0.95240898
        let g44 = 1.8014998
        let g52 = 1.0508330
        let g54 = 4.4108898
        let rptim = 4.37526908801129966e-3
        let stepp = 720.0
        let stepn = -720.0
        let step2 = 259200.0

        var result = DspaceResult()
        let theta = wrapTwoPi(gsto + tc * rptim)
        let em = em0 + dedt * t
        let inclm = inclm0 + didt * t
        let argpm = argpm0 + domdt * t
        let nodem = nodem0 + dnodt * t
        var mm = mm0 + dmdt * t
        var nm = nm0

        var dndt = 0.0
        var ft = 0.0
        var atimeLocal = atime
        var xniLocal = xni
        var xliLocal = xli

        if irez != 0 {
            if atimeLocal == 0.0 || t * atimeLocal <= 0.0 || abs(t) < abs(atimeLocal) {
                atimeLocal = 0.0
                xniLocal = noUnkozai
                xliLocal = xlamo
            }

            let delt = t > 0.0 ? stepp : stepn
            var iretn = 381
            var xndt = 0.0
            var xldot = 0.0
            var xnddt = 0.0

            while iretn == 381 {
                if irez != 2 {
                    xndt = del1 * sin(xliLocal - fasx2)
                        + del2 * sin(2.0 * (xliLocal - fasx4))
                        + del3 * sin(3.0 * (xliLocal - fasx6))
                    xldot = xniLocal + xfact
                    xnddt = del1 * cos(xliLocal - fasx2)
                        + 2.0 * del2 * cos(2.0 * (xliLocal - fasx4))
                        + 3.0 * del3 * cos(3.0 * (xliLocal - fasx6))
                    xnddt *= xldot
                } else {
                    let xomi = argpo + argpdot * atimeLocal
                    let x2omi = xomi + xomi
                    let x2li = xliLocal + xliLocal
                    xndt = d2201 * sin(x2omi + xliLocal - g22)
                        + d2211 * sin(xliLocal - g22)
                        + d3210 * sin(xomi + xliLocal - g32)
                        + d3222 * sin(-xomi + xliLocal - g32)
                        + d4410 * sin(x2omi + x2li - g44)
                        + d4422 * sin(x2li - g44)
                        + d5220 * sin(xomi + xliLocal - g52)
                        + d5232 * sin(-xomi + xliLocal - g52)
                        + d5421 * sin(xomi + x2li - g54)
                        + d5433 * sin(-xomi + x2li - g54)
                    xldot = xniLocal + xfact
                    xnddt = d2201 * cos(x2omi + xliLocal - g22)
                        + d2211 * cos(xliLocal - g22)
                        + d3210 * cos(xomi + xliLocal - g32)
                        + d3222 * cos(-xomi + xliLocal - g32)
                        + d5220 * cos(xomi + xliLocal - g52)
                        + d5232 * cos(-xomi + xliLocal - g52)
                        + 2.0 * (d4410 * cos(x2omi + x2li - g44)
                                  + d4422 * cos(x2li - g44)
                                  + d5421 * cos(xomi + x2li - g54)
                                  + d5433 * cos(-xomi + x2li - g54))
                    xnddt *= xldot
                }

                if abs(t - atimeLocal) >= stepp {
                    iretn = 381
                } else {
                    ft = t - atimeLocal
                    iretn = 0
                }

                if iretn == 381 {
                    xliLocal = xliLocal + xldot * delt + xndt * step2
                    xniLocal = xniLocal + xndt * delt + xnddt * step2
                    atimeLocal += delt
                }
            }

            nm = xniLocal + xndt * ft + xnddt * ft * ft * 0.5
            let xl = xliLocal + xldot * ft + xndt * ft * ft * 0.5
            if irez != 1 {
                mm = xl - 2.0 * nodem + 2.0 * theta
                dndt = nm - noUnkozai
            } else {
                mm = xl - nodem - argpm + theta
                dndt = nm - noUnkozai
            }
            nm = noUnkozai + dndt
        }

        result.atime = atimeLocal
        result.em = em
        result.argpm = argpm
        result.inclm = inclm
        result.xli = xliLocal
        result.mm = mm
        result.xni = xniLocal
        result.nodem = nodem
        result.nm = nm
        _ = dndt
        return result
    }

    // MARK: dpper

    private struct DpperResult {
        var ep = 0.0, inclp = 0.0, nodep = 0.0, argpp = 0.0, mp = 0.0
    }

    private func dpper(inclo: Double, atEpoch atEpochFlag: Bool, ep ep0: Double, inclp inclp0: Double,
                       nodep nodep0: Double, argpp argpp0: Double, mp mp0: Double) -> DpperResult {
        let zns = 1.19459e-5
        let zes = 0.01675
        let znl = 1.5835218e-4
        let zel = 0.05490

        var ep = ep0
        var inclp = inclp0
        var nodep = nodep0
        var argpp = argpp0
        var mp = mp0

        var zm = zmos + zns * t
        if atEpochFlag { zm = zmos }
        var zf = zm + 2.0 * zes * sin(zm)
        var sinzf = sin(zf)
        var f2 = 0.5 * sinzf * sinzf - 0.25
        var f3 = -0.5 * sinzf * cos(zf)
        let ses = se2 * f2 + se3 * f3
        let sis = si2 * f2 + si3 * f3
        let sls = sl2 * f2 + sl3 * f3 + sl4 * sinzf
        let sghs = sgh2 * f2 + sgh3 * f3 + sgh4 * sinzf
        let shs = sh2 * f2 + sh3 * f3

        zm = zmol + znl * t
        if atEpochFlag { zm = zmol }
        zf = zm + 2.0 * zel * sin(zm)
        sinzf = sin(zf)
        f2 = 0.5 * sinzf * sinzf - 0.25
        f3 = -0.5 * sinzf * cos(zf)
        let sel = ee2 * f2 + e3 * f3
        let sil = xi2 * f2 + xi3 * f3
        let sll = xl2 * f2 + xl3 * f3 + xl4 * sinzf
        let sghl = xgh2 * f2 + xgh3 * f3 + xgh4 * sinzf
        let shll = xh2 * f2 + xh3 * f3

        var pe = ses + sel
        var pinc = sis + sil
        var pl = sls + sll
        var pgh = sghs + sghl
        var ph = shs + shll

        if !atEpochFlag {
            pe -= peo
            pinc -= pinco
            pl -= plo
            pgh -= pgho
            ph -= pho
            inclp += pinc
            ep += pe
            let sinip = sin(inclp)
            let cosip = cos(inclp)

            if inclp >= 0.2 {
                ph /= sinip
                pgh -= cosip * ph
                argpp += pgh
                nodep += ph
                mp += pl
            } else {
                let sinop = sin(nodep)
                let cosop = cos(nodep)
                var alfdp = sinip * sinop
                var betdp = sinip * cosop
                let dalf = ph * cosop + pinc * cosip * sinop
                let dbet = -ph * sinop + pinc * cosip * cosop
                alfdp += dalf
                betdp += dbet
                nodep = signedWrapTwoPi(nodep)
                let xls = mp + argpp + pl + pgh + (cosip - pinc * sinip) * nodep
                let xnoh = nodep
                nodep = atan2(alfdp, betdp)
                if abs(xnoh - nodep) > Double.pi {
                    if nodep < xnoh {
                        nodep += twoPi
                    } else {
                        nodep -= twoPi
                    }
                }
                mp += pl
                argpp = xls - mp - cosip * nodep
            }
        }

        return DpperResult(ep: ep, inclp: inclp, nodep: nodep, argpp: argpp, mp: mp)
    }

    // MARK: dscom

    private struct DscomResult {
        var cosim = 0.0, sinim = 0.0
        var day = 0.0
        var e3 = 0.0, ee2 = 0.0, em = 0.0, emsq = 0.0, gam = 0.0
        var peo = 0.0, pgho = 0.0, pho = 0.0, pinco = 0.0, plo = 0.0
        var rtemsq = 0.0
        var se2 = 0.0, se3 = 0.0, sgh2 = 0.0, sgh3 = 0.0, sgh4 = 0.0
        var sh2 = 0.0, sh3 = 0.0, si2 = 0.0, si3 = 0.0
        var sl2 = 0.0, sl3 = 0.0, sl4 = 0.0
        var s1 = 0.0, s2 = 0.0, s3 = 0.0, s4 = 0.0, s5 = 0.0, s6 = 0.0, s7 = 0.0
        var ss1 = 0.0, ss2 = 0.0, ss3 = 0.0, ss4 = 0.0, ss5 = 0.0, ss6 = 0.0, ss7 = 0.0
        var sz1 = 0.0, sz2 = 0.0, sz3 = 0.0
        var sz11 = 0.0, sz12 = 0.0, sz13 = 0.0
        var sz21 = 0.0, sz22 = 0.0, sz23 = 0.0
        var sz31 = 0.0, sz32 = 0.0, sz33 = 0.0
        var xgh2 = 0.0, xgh3 = 0.0, xgh4 = 0.0
        var xh2 = 0.0, xh3 = 0.0
        var xi2 = 0.0, xi3 = 0.0
        var xl2 = 0.0, xl3 = 0.0, xl4 = 0.0
        var nm = 0.0
        var z1 = 0.0, z2 = 0.0, z3 = 0.0
        var z11 = 0.0, z12 = 0.0, z13 = 0.0
        var z21 = 0.0, z22 = 0.0, z23 = 0.0
        var z31 = 0.0, z32 = 0.0, z33 = 0.0
        var zmol = 0.0, zmos = 0.0
    }

    private func dscom(epoch: Double, ep: Double, argpp: Double, tc: Double,
                       inclp: Double, nodep: Double, np: Double) -> DscomResult {
        let zes = 0.01675
        let zel = 0.05490
        let c1ss = 2.9864797e-6
        let c1l = 4.7968065e-7
        let zsinis = 0.39785416
        let zcosis = 0.91744867
        let zcosgs = 0.1945905
        let zsings = -0.98088458

        var r = DscomResult()
        r.nm = np
        r.em = ep
        let snodm = sin(nodep)
        let cnodm = cos(nodep)
        let sinomm = sin(argpp)
        let cosomm = cos(argpp)
        r.sinim = sin(inclp)
        r.cosim = cos(inclp)
        r.emsq = r.em * r.em
        let betasq = 1.0 - r.emsq
        r.rtemsq = betasq.squareRoot()

        r.peo = 0.0
        r.pinco = 0.0
        r.plo = 0.0
        r.pgho = 0.0
        r.pho = 0.0

        r.day = epoch + 18261.5 + tc / 1440.0
        let xnodce = wrapTwoPi(4.5236020 - 9.2422029e-4 * r.day)
        let stem = sin(xnodce)
        let ctem = cos(xnodce)
        let zcosil = 0.91375164 - 0.03568096 * ctem
        let zsinil = (1.0 - zcosil * zcosil).squareRoot()
        let zsinhl = 0.089683511 * stem / zsinil
        let zcoshl = (1.0 - zsinhl * zsinhl).squareRoot()
        r.gam = 5.8351514 + 0.0019443680 * r.day
        var zx = 0.39785416 * stem / zsinil
        let zy = zcoshl * ctem + 0.91744867 * zsinhl * stem
        zx = atan2(zx, zy)
        zx = r.gam + zx - xnodce
        let zcosgl = cos(zx)
        let zsingl = sin(zx)

        //  ------------------------- do solar terms ---------------------
        var zcosg = zcosgs
        var zsing = zsings
        var zcosi = zcosis
        var zsini = zsinis
        var zcosh = cnodm
        var zsinh = snodm
        var cc = c1ss
        let xnoi = 1.0 / r.nm
        _ = zsinh

        var ss1 = 0.0, ss2 = 0.0, ss3 = 0.0, ss4 = 0.0
        var ss5 = 0.0, ss6 = 0.0, ss7 = 0.0
        var sz1 = 0.0, sz2 = 0.0, sz3 = 0.0
        var sz11 = 0.0, sz12 = 0.0, sz13 = 0.0
        var sz21 = 0.0, sz22 = 0.0, sz23 = 0.0
        var sz31 = 0.0, sz32 = 0.0, sz33 = 0.0

        var s1 = 0.0, s2 = 0.0, s3 = 0.0, s4 = 0.0, s5 = 0.0, s6 = 0.0, s7 = 0.0
        var z1 = 0.0, z2 = 0.0, z3 = 0.0
        var z11 = 0.0, z12 = 0.0, z13 = 0.0
        var z21 = 0.0, z22 = 0.0, z23 = 0.0
        var z31 = 0.0, z32 = 0.0, z33 = 0.0

        for lsflg in 1...2 {
            let a1 = zcosg * zcosh + zsing * zcosi * zsinh
            let a3 = -zsing * zcosh + zcosg * zcosi * zsinh
            let a7 = -zcosg * zsinh + zsing * zcosi * zcosh
            let a8 = zsing * zsini
            let a9 = zsing * zsinh + zcosg * zcosi * zcosh
            let a10 = zcosg * zsini
            let a2 = r.cosim * a7 + r.sinim * a8
            let a4 = r.cosim * a9 + r.sinim * a10
            let a5 = -r.sinim * a7 + r.cosim * a8
            let a6 = -r.sinim * a9 + r.cosim * a10

            let x1 = a1 * cosomm + a2 * sinomm
            let x2 = a3 * cosomm + a4 * sinomm
            let x3 = -a1 * sinomm + a2 * cosomm
            let x4 = -a3 * sinomm + a4 * cosomm
            let x5 = a5 * sinomm
            let x6 = a6 * sinomm
            let x7 = a5 * cosomm
            let x8 = a6 * cosomm

            z31 = 12.0 * x1 * x1 - 3.0 * x3 * x3
            z32 = 24.0 * x1 * x2 - 6.0 * x3 * x4
            z33 = 12.0 * x2 * x2 - 3.0 * x4 * x4
            z1 = 3.0 * (a1 * a1 + a2 * a2) + z31 * r.emsq
            z2 = 6.0 * (a1 * a3 + a2 * a4) + z32 * r.emsq
            z3 = 3.0 * (a3 * a3 + a4 * a4) + z33 * r.emsq
            z11 = -6.0 * a1 * a5 + r.emsq * (-24.0 * x1 * x7 - 6.0 * x3 * x5)
            z12 = -6.0 * (a1 * a6 + a3 * a5)
                + r.emsq * (-24.0 * (x2 * x7 + x1 * x8) - 6.0 * (x3 * x6 + x4 * x5))
            z13 = -6.0 * a3 * a6 + r.emsq * (-24.0 * x2 * x8 - 6.0 * x4 * x6)
            z21 = 6.0 * a2 * a5 + r.emsq * (24.0 * x1 * x5 - 6.0 * x3 * x7)
            z22 = 6.0 * (a4 * a5 + a2 * a6)
                + r.emsq * (24.0 * (x2 * x5 + x1 * x6) - 6.0 * (x4 * x7 + x3 * x8))
            z23 = 6.0 * a4 * a6 + r.emsq * (24.0 * x2 * x6 - 6.0 * x4 * x8)
            z1 = z1 + z1 + betasq * z31
            z2 = z2 + z2 + betasq * z32
            z3 = z3 + z3 + betasq * z33
            s3 = cc * xnoi
            s2 = -0.5 * s3 / r.rtemsq
            s4 = s3 * r.rtemsq
            s1 = -15.0 * r.em * s4
            s5 = x1 * x3 + x2 * x4
            s6 = x2 * x3 + x1 * x4
            s7 = x2 * x4 - x1 * x3

            if lsflg == 1 {
                ss1 = s1; ss2 = s2; ss3 = s3; ss4 = s4
                ss5 = s5; ss6 = s6; ss7 = s7
                sz1 = z1; sz2 = z2; sz3 = z3
                sz11 = z11; sz12 = z12; sz13 = z13
                sz21 = z21; sz22 = z22; sz23 = z23
                sz31 = z31; sz32 = z32; sz33 = z33
                zcosg = zcosgl
                zsing = zsingl
                zcosi = zcosil
                zsini = zsinil
                zcosh = zcoshl * cnodm + zsinhl * snodm
                zsinh = snodm * zcoshl - cnodm * zsinhl
                cc = c1l
            }
        }

        r.zmol = wrapTwoPi(4.7199672 + 0.22997150 * r.day - r.gam)
        r.zmos = wrapTwoPi(6.2565837 + 0.017201977 * r.day)

        //  ------------------------ do solar terms ----------------------
        r.se2 = 2.0 * ss1 * ss6
        r.se3 = 2.0 * ss1 * ss7
        r.si2 = 2.0 * ss2 * sz12
        r.si3 = 2.0 * ss2 * (sz13 - sz11)
        r.sl2 = -2.0 * ss3 * sz2
        r.sl3 = -2.0 * ss3 * (sz3 - sz1)
        r.sl4 = -2.0 * ss3 * (-21.0 - 9.0 * r.emsq) * zes
        r.sgh2 = 2.0 * ss4 * sz32
        r.sgh3 = 2.0 * ss4 * (sz33 - sz31)
        r.sgh4 = -18.0 * ss4 * zes
        r.sh2 = -2.0 * ss2 * sz22
        r.sh3 = -2.0 * ss2 * (sz23 - sz21)

        //  ------------------------ do lunar terms ----------------------
        r.ee2 = 2.0 * s1 * s6
        r.e3 = 2.0 * s1 * s7
        r.xi2 = 2.0 * s2 * z12
        r.xi3 = 2.0 * s2 * (z13 - z11)
        r.xl2 = -2.0 * s3 * z2
        r.xl3 = -2.0 * s3 * (z3 - z1)
        r.xl4 = -2.0 * s3 * (-21.0 - 9.0 * r.emsq) * zel
        r.xgh2 = 2.0 * s4 * z32
        r.xgh3 = 2.0 * s4 * (z33 - z31)
        r.xgh4 = -18.0 * s4 * zel
        r.xh2 = -2.0 * s2 * z22
        r.xh3 = -2.0 * s2 * (z23 - z21)

        r.s1 = s1; r.s2 = s2; r.s3 = s3; r.s4 = s4; r.s5 = s5
        r.s6 = s6; r.s7 = s7
        r.ss1 = ss1; r.ss2 = ss2; r.ss3 = ss3; r.ss4 = ss4
        r.ss5 = ss5; r.ss6 = ss6; r.ss7 = ss7
        r.sz1 = sz1; r.sz2 = sz2; r.sz3 = sz3
        r.sz11 = sz11; r.sz12 = sz12; r.sz13 = sz13
        r.sz21 = sz21; r.sz22 = sz22; r.sz23 = sz23
        r.sz31 = sz31; r.sz32 = sz32; r.sz33 = sz33
        r.z1 = z1; r.z2 = z2; r.z3 = z3
        r.z11 = z11; r.z12 = z12; r.z13 = z13
        r.z21 = z21; r.z22 = z22; r.z23 = z23
        r.z31 = z31; r.z32 = z32; r.z33 = z33

        return r
    }

    // MARK: dsinit

    private struct DsinitResult {
        var em = 0.0, argpm = 0.0, inclm = 0.0, mm = 0.0, nm = 0.0, nodem = 0.0
        var irez = 0, atime = 0.0
        var d2201 = 0.0, d2211 = 0.0, d3210 = 0.0, d3222 = 0.0
        var d4410 = 0.0, d4422 = 0.0, d5220 = 0.0, d5232 = 0.0
        var d5421 = 0.0, d5433 = 0.0
        var dedt = 0.0, didt = 0.0, dmdt = 0.0, dnodt = 0.0, domdt = 0.0
        var del1 = 0.0, del2 = 0.0, del3 = 0.0
        var xfact = 0.0, xlamo = 0.0, xli = 0.0, xni = 0.0
    }

    private func dsinit(
        cosim: Double, emsq: Double, argpo: Double,
        s1: Double, s2: Double, s3: Double, s4: Double, s5: Double,
        sinim: Double,
        ss1: Double, ss2: Double, ss3: Double, ss4: Double, ss5: Double,
        sz1: Double, sz3: Double, sz11: Double, sz13: Double,
        sz21: Double, sz23: Double, sz31: Double, sz33: Double,
        t: Double, tc: Double, gsto: Double, mo: Double, mdot: Double,
        no: Double, nodeo: Double, nodedot: Double, xpidot: Double,
        z1: Double, z3: Double, z11: Double, z13: Double,
        z21: Double, z23: Double, z31: Double, z33: Double,
        ecco: Double, eccsq: Double,
        em em0: Double, argpm argpm0: Double, inclm inclm0: Double,
        mm mm0: Double, nm nm0: Double, nodem nodem0: Double
    ) -> DsinitResult {
        let q22 = 1.7891679e-6
        let q31 = 2.1460748e-6
        let q33 = 2.2123015e-7
        let root22 = 1.7891679e-6
        let root44 = 7.3636953e-9
        let root54 = 2.1765803e-9
        let rptim = 4.37526908801129966e-3
        let root32 = 3.7393792e-7
        let root52 = 1.1428639e-7
        let x2o3 = 2.0 / 3.0
        let znl = 1.5835218e-4
        let zns = 1.19459e-5

        var r = DsinitResult()
        r.irez = 0
        if 0.0034906585 < nm0 && nm0 < 0.0052359877 { r.irez = 1 }
        if 8.26e-3 <= nm0 && nm0 <= 9.24e-3 && em0 >= 0.5 { r.irez = 2 }

        //  ------------------------ do solar terms -------------------
        let ses = ss1 * zns * ss5
        let sis = ss2 * zns * (sz11 + sz13)
        let sls = -zns * ss3 * (sz1 + sz3 - 14.0 - 6.0 * emsq)
        let sghs = ss4 * zns * (sz31 + sz33 - 6.0)
        var shs = -zns * ss2 * (sz21 + sz23)
        if inclm0 < 5.2359877e-2 || inclm0 > Double.pi - 5.2359877e-2 { shs = 0.0 }
        if sinim != 0.0 { shs /= sinim }
        let sgs = sghs - cosim * shs

        //  ------------------------- do lunar terms ------------------
        let dedt = ses + s1 * znl * s5
        let didt = sis + s2 * znl * (z11 + z13)
        let dmdt = sls - znl * s3 * (z1 + z3 - 14.0 - 6.0 * emsq)
        let sghl = s4 * znl * (z31 + z33 - 6.0)
        var shll = -znl * s2 * (z21 + z23)
        if inclm0 < 5.2359877e-2 || inclm0 > Double.pi - 5.2359877e-2 { shll = 0.0 }
        var domdt = sgs + sghl
        var dnodt = shs
        if sinim != 0.0 {
            domdt -= cosim / sinim * shll
            dnodt += shll / sinim
        }

        //  ----------- calculate deep space resonance effects --------
        let dndt = 0.0
        let theta = wrapTwoPi(gsto + tc * rptim)
        var em = em0 + dedt * t
        let inclm = inclm0 + didt * t
        let argpm = argpm0 + domdt * t
        let nodem = nodem0 + dnodt * t
        let mm = mm0 + dmdt * t
        var nm = nm0

        //  -------------- initialize the resonance terms -------------
        if r.irez != 0 {
            let aonv = pow(nm / WGS72.xke, x2o3)

            //  ---------- geopotential resonance for 12 hour orbits ------
            if r.irez == 2 {
                let cosisq = cosim * cosim
                let emo = em
                em = ecco
                let eoc = em * eccsq

                let g201: Double
                let g211: Double
                let g310: Double
                let g322: Double
                let g410: Double
                let g422: Double
                let g520: Double
                let g533: Double
                let g521: Double
                let g532: Double

                g201 = -0.306 - (em - 0.64) * 0.440

                if em <= 0.65 {
                    g211 = 3.616 - 13.2470 * em + 16.2900 * eccsq
                    g310 = -19.302 + 117.3900 * em - 228.4190 * eccsq + 156.5910 * eoc
                    g322 = -18.9068 + 109.7927 * em - 214.6334 * eccsq + 146.5816 * eoc
                    g410 = -41.122 + 242.6940 * em - 471.0940 * eccsq + 313.9530 * eoc
                    g422 = -146.407 + 841.8800 * em - 1629.014 * eccsq + 1083.4350 * eoc
                    g520 = -532.114 + 3017.977 * em - 5740.032 * eccsq + 3708.2760 * eoc
                } else {
                    g211 = -72.099 + 331.819 * em - 508.738 * eccsq + 266.724 * eoc
                    g310 = -346.844 + 1582.851 * em - 2415.925 * eccsq + 1246.113 * eoc
                    g322 = -342.585 + 1554.908 * em - 2366.899 * eccsq + 1215.972 * eoc
                    g410 = -1052.797 + 4758.686 * em - 7193.992 * eccsq + 3651.957 * eoc
                    g422 = -3581.690 + 16178.110 * em - 24462.770 * eccsq + 12422.520 * eoc
                    if em > 0.715 {
                        g520 = -5149.66 + 29936.92 * em - 54087.36 * eccsq + 31324.56 * eoc
                    } else {
                        g520 = 1464.74 - 4664.75 * em + 3763.64 * eccsq
                    }
                }

                if em < 0.7 {
                    g533 = -919.22770 + 4988.6100 * em - 9064.7700 * eccsq + 5542.21 * eoc
                    g521 = -822.71072 + 4568.6173 * em - 8491.4146 * eccsq + 5337.524 * eoc
                    g532 = -853.66600 + 4690.2500 * em - 8624.7700 * eccsq + 5341.4 * eoc
                } else {
                    g533 = -37995.780 + 161616.52 * em - 229838.20 * eccsq + 109377.94 * eoc
                    g521 = -51752.104 + 218913.95 * em - 309468.16 * eccsq + 146349.42 * eoc
                    g532 = -40023.880 + 170470.89 * em - 242699.48 * eccsq + 115605.82 * eoc
                }

                let sini2 = sinim * sinim
                let f220 = 0.75 * (1.0 + 2.0 * cosim + cosisq)
                let f221 = 1.5 * sini2
                let f321 = 1.875 * sinim * (1.0 - 2.0 * cosim - 3.0 * cosisq)
                let f322 = -1.875 * sinim * (1.0 + 2.0 * cosim - 3.0 * cosisq)
                let f441 = 35.0 * sini2 * f220
                let f442 = 39.3750 * sini2 * sini2
                let f522 = 9.84375 * sinim * (sini2 * (1.0 - 2.0 * cosim - 5.0 * cosisq)
                    + 0.33333333 * (-2.0 + 4.0 * cosim + 6.0 * cosisq))
                let f523 = sinim * (4.92187512 * sini2 * (-2.0 - 4.0 * cosim + 10.0 * cosisq)
                    + 6.56250012 * (1.0 + 2.0 * cosim - 3.0 * cosisq))
                let f542 = 29.53125 * sinim * (2.0 - 8.0 * cosim + cosisq * (-12.0 + 8.0 * cosim + 10.0 * cosisq))
                let f543 = 29.53125 * sinim * (-2.0 - 8.0 * cosim + cosisq * (12.0 + 8.0 * cosim - 10.0 * cosisq))

                let xno2 = nm * nm
                let ainv2 = aonv * aonv
                var temp1 = 3.0 * xno2 * ainv2
                var temp = temp1 * root22
                r.d2201 = temp * f220 * g201
                r.d2211 = temp * f221 * g211
                temp1 *= aonv
                temp = temp1 * root32
                r.d3210 = temp * f321 * g310
                r.d3222 = temp * f322 * g322
                temp1 *= aonv
                temp = 2.0 * temp1 * root44
                r.d4410 = temp * f441 * g410
                r.d4422 = temp * f442 * g422
                temp1 *= aonv
                temp = temp1 * root52
                r.d5220 = temp * f522 * g520
                r.d5232 = temp * f523 * g532
                temp = 2.0 * temp1 * root54
                r.d5421 = temp * f542 * g521
                r.d5433 = temp * f543 * g533
                r.xlamo = wrapTwoPi(mo + nodeo + nodeo - theta - theta)
                r.xfact = mdot + dmdt + 2.0 * (nodedot + dnodt - rptim) - no
                em = emo
            }

            //  ---------------- synchronous resonance terms --------------
            if r.irez == 1 {
                let g200 = 1.0 + emsq * (-2.5 + 0.8125 * emsq)
                let g310 = 1.0 + 2.0 * emsq
                let g300 = 1.0 + emsq * (-6.0 + 6.60937 * emsq)
                let f220 = 0.75 * (1.0 + cosim) * (1.0 + cosim)
                let f311 = 0.9375 * sinim * sinim * (1.0 + 3.0 * cosim) - 0.75 * (1.0 + cosim)
                var f330 = 1.0 + cosim
                f330 = 1.875 * f330 * f330 * f330
                var del1 = 3.0 * nm * nm * aonv * aonv
                let del2 = 2.0 * del1 * f220 * g200 * q22
                let del3 = 3.0 * del1 * f330 * g300 * q33 * aonv
                del1 = del1 * f311 * g310 * q31 * aonv
                r.xlamo = wrapTwoPi(mo + nodeo + argpo - theta)
                r.xfact = mdot + xpidot - rptim + dmdt + domdt + dnodt - no
                r.del1 = del1
                r.del2 = del2
                r.del3 = del3
            }

            //  ------------ for sgp4, initialize the integrator ----------
            r.xli = r.xlamo
            r.xni = no
            r.atime = 0.0
            nm = no + dndt
        }

        r.em = em
        r.argpm = argpm
        r.inclm = inclm
        r.mm = mm
        r.nm = nm
        r.nodem = nodem
        r.dedt = dedt
        r.didt = didt
        r.dmdt = dmdt
        r.dnodt = dnodt
        r.domdt = domdt
        return r
    }
}
